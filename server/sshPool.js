const { Client: SshClient } = require('ssh2');
const { isBlockedCommand } = require('./parksCli');

const ANSI_ESCAPE_RE = /\x1b\[[0-9;?<=>!]*[\x20-\x2f]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[=>()]|\x00/g;
function stripAnsi(s) {
  return String(s || '').replace(ANSI_ESCAPE_RE, '');
}

const PROMPT_LINE_REGEX =
  /^\s*[*~+\[]?[A-Za-z0-9_.:/@\-\[\]+*]+(?:[ \t]+[A-Za-z0-9_.:/@\-\[\]+*]+)*(?:\([^)\r\n]+\))?\s*[#>]\s*$/;
const PROMPT_REGEX =
  /(?:^|\r|\n)\s*[*~+\[]?[A-Za-z0-9_.:/@\-\[\]+*]+(?:[ \t]+[A-Za-z0-9_.:/@\-\[\]+*]+)*(?:\([^)\r\n]+\))?\s*[#>]\s*$/;
const MORE_REGEX = /--More--\s*$/i;

function cleanCommandOutput(rawBuffer, cmd) {
  let text = stripAnsi(rawBuffer).replace(/\r/g, '').replace(/[ \t]*--More--[ \t]*/gi, '');
  const lines = text.split('\n');
  // Drop echoed command at the start if present
  if (lines.length > 0 && lines[0].trim().startsWith(cmd.trim())) {
    lines.shift();
  }
  // Drop trailing prompt line
  if (lines.length > 0 && PROMPT_LINE_REGEX.test(lines[lines.length - 1])) {
    lines.pop();
  }
  return lines.join('\n').trim();
}

const TRANSIENT_SSH_ERROR_RE =
  /ECONNRESET|EPIPE|Channel open failure|Connection lost before handshake|Sessão SSH encerrada|Conexão SSH encerrada/i;
const HARD_UNREACHABLE_SSH_RE =
  /ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|Timed out while waiting for handshake/i;

function isCommandAllowedForBatch(cmd, olt, commands, options = {}) {
  if (!isBlockedCommand(cmd)) return true;
  const trimmed = String(cmd || '').trim();
  // Permite "reload" exclusivamente na ONU-alvo via executor ONU quando "opmode bridge" está presente no lote
  const isOnuTarget = String(olt?.id || '').startsWith('onu-');
  const hasOpModeBridge =
    Array.isArray(commands) && commands.some((c) => /\bopmode\s+bridge\b/i.test(String(c || '').trim()));
  if (
    isOnuTarget &&
    options.readOnly === false &&
    options.allowOnuReload === true &&
    hasOpModeBridge &&
    /^reload$/i.test(trimmed)
  ) {
    return true;
  }
  // Permite "shutdown" somente em janela explícita de reparo de porta PON quando allowPortBounce === true
  if (
    !isOnuTarget &&
    options.readOnly === false &&
    options.allowPortBounce === true &&
    /^shutdown\b/i.test(trimmed)
  ) {
    const idx = Array.isArray(commands) ? commands.findIndex((c) => String(c || '').trim() === trimmed) : -1;
    const prevCmds = idx > 0 ? commands.slice(0, idx) : Array.isArray(commands) ? commands : [];
    const hasInterfaceGpon = prevCmds.some((c) => /^\s*interface\s+gpon/i.test(String(c || '').trim()));
    if (hasInterfaceGpon) {
      return true;
    }
  }
  return false;
}

class BackgroundYield extends Error {
  constructor(partial = {}) {
    super('BACKGROUND_YIELD');
    this.name = 'BackgroundYield';
    this.partial = partial;
  }
}

class SshSessionPool {
  constructor({ idleTimeoutMs = 3500 } = {}) {
    this.idleTimeoutMs = idleTimeoutMs;
    this.sessions = new Map(); // oltId -> { conn, stream, busy, idleTimer, credKey, alive }
    this.lanes = new Map();    // oltId -> { userQueue: [], bgQueue: [], running: false }
    this._bgYieldCount = 0;
  }

  getStats() {
    let activeSessions = 0;
    let busySessions = 0;
    for (const s of this.sessions.values()) {
      if (s && s.alive !== false) activeSessions += 1;
      if (s && s.busy) busySessions += 1;
    }
    let userQueueDepth = 0;
    let bgQueueDepth = 0;
    for (const lane of this.lanes.values()) {
      userQueueDepth += lane.userQueue.length;
      bgQueueDepth += lane.bgQueue.length;
    }
    return {
      activeSessions,
      busySessions,
      totalLanes: this.lanes.size,
      userQueueDepth,
      bgQueueDepth,
      bgYieldCount: this._bgYieldCount || 0
    };
  }

  hasUserWaiting(oltId) {
    const lane = this.lanes.get(oltId);
    return Boolean(lane && lane.userQueue.length > 0);
  }

  _enqueue(oltId, fn, priority = 'user') {
    let lane = this.lanes.get(oltId);
    if (!lane) {
      lane = { userQueue: [], bgQueue: [], running: false };
      this.lanes.set(oltId, lane);
    }
    return new Promise((resolve, reject) => {
      const task = { fn, resolve, reject };
      if (priority === 'background') {
        lane.bgQueue.push(task);
      } else {
        lane.userQueue.push(task);
      }
      if (!lane.running) {
        void this._drainLane(oltId);
      }
    });
  }

  async _drainLane(oltId) {
    const lane = this.lanes.get(oltId);
    if (!lane || lane.running) return;
    lane.running = true;
    try {
      while (lane.userQueue.length > 0 || lane.bgQueue.length > 0) {
        const next = lane.userQueue.shift() || lane.bgQueue.shift();
        if (!next) break;
        try {
          const val = await next.fn();
          next.resolve(val);
        } catch (err) {
          next.reject(err);
        }
      }
    } finally {
      lane.running = false;
      if (lane.userQueue.length === 0 && lane.bgQueue.length === 0 && this.lanes.get(oltId) === lane) {
        this.lanes.delete(oltId);
      }
    }
  }

  _destroyConn(conn, delayMs = 450) {
    if (!conn) return;
    try {
      conn.end();
    } catch {}
    const t = setTimeout(() => {
      try {
        conn.destroy();
      } catch {}
    }, Math.max(50, delayMs));
    if (typeof t.unref === 'function') t.unref();
  }

  _clearIdle(sess) {
    if (sess && sess.idleTimer) {
      clearTimeout(sess.idleTimer);
      sess.idleTimer = null;
    }
  }

  _closeSessionInstance(oltId, sess) {
    if (!sess) return;
    this._clearIdle(sess);
    sess.alive = false;
    if (this.sessions.get(oltId) === sess) {
      this.sessions.delete(oltId);
    }
    try {
      if (sess.stream && !sess.stream.destroyed && sess.stream.writable) {
        sess.stream.write('exit\n');
      }
    } catch {}
    this._destroyConn(sess.conn, 400);
  }

  closeOlt(oltId) {
    const sess = this.sessions.get(oltId);
    if (!sess) return;
    this._closeSessionInstance(oltId, sess);
  }

  closeAll() {
    for (const oltId of Array.from(this.sessions.keys())) {
      this.closeOlt(oltId);
    }
  }

  release(oltId) {
    const sess = this.sessions.get(oltId);
    if (!sess || sess.busy) return;
    this._closeSessionInstance(oltId, sess);
  }

  async closeOltAndWait(oltId, maxWaitMs = 700) {
    const sess = this.sessions.get(oltId);
    if (!sess) return;
    this._clearIdle(sess);
    sess.alive = false;
    if (this.sessions.get(oltId) === sess) {
      this.sessions.delete(oltId);
    }
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(t);
        try {
          sess.conn?.destroy();
        } catch {}
        setTimeout(resolve, 80);
      };
      const t = setTimeout(finish, maxWaitMs);
      if (typeof t.unref === 'function') t.unref();
      try {
        sess.conn?.once('close', finish);
      } catch {}
      try {
        if (sess.stream && !sess.stream.destroyed && sess.stream.writable) {
          sess.stream.write('exit\n');
        }
      } catch {}
      try {
        sess.conn?.end();
      } catch {
        finish();
      }
    });
  }

  _touchIdle(oltId, sess) {
    this._clearIdle(sess);
    if (!sess || sess.busy || !sess.alive || this.sessions.get(oltId) !== sess) return;
    sess.idleTimer = setTimeout(() => {
      if (!sess.busy && this.sessions.get(oltId) === sess) {
        this._closeSessionInstance(oltId, sess);
      }
    }, this.idleTimeoutMs);
    if (typeof sess.idleTimer.unref === 'function') sess.idleTimer.unref();
  }

  _openSession(olt, creds) {
    const credKey = `${olt.host}:${olt.port}:${creds.username}:${creds.password}`;
    return new Promise((resolve, reject) => {
      const conn = new SshClient();
      let settled = false;
      let readyFired = false;
      let initBuf = '';

      const fail = (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(openTimer);
        this._destroyConn(conn, 250);
        reject(err);
      };

      const openTimer = setTimeout(() => {
        const msg = readyFired
          ? `Timeout ao inicializar terminal CLI em ${olt.name || olt.host} (${olt.host}:${olt.port}) — sessões VTY ocupadas ou prompt não responsivo`
          : `Timeout ao abrir sessão SSH em ${olt.name || olt.host} (${olt.host}:${olt.port}) — verifique conectividade de rede ou limite VTY`;
        const e = new Error(msg);
        e.code = readyFired ? 'SSH_SHELL_TIMEOUT' : 'SSH_CONNECT_TIMEOUT';
        fail(e);
      }, 16000);
      if (typeof openTimer.unref === 'function') openTimer.unref();

      const onPreInitConnClose = () => {
        if (settled) return;
        const e = new Error(
          readyFired
            ? `Sessão SSH encerrada pela OLT ${olt.name || olt.host} (${olt.host}:${olt.port}) logo após autenticar — provável limite de linhas VTY atingido`
            : `Conexão SSH encerrada antes de concluir handshake em ${olt.name || olt.host} (${olt.host}:${olt.port})`
        );
        e.code = readyFired ? 'SSH_VTY_EXHAUSTED' : 'SSH_CLOSED_EARLY';
        fail(e);
      };
      conn.once('close', onPreInitConnClose);

      conn.on('ready', () => {
        readyFired = true;
        conn.shell({ term: 'vt100', cols: 160, rows: 48 }, (err, stream) => {
          if (err) {
            clearTimeout(openTimer);
            const e = new Error(
              `Falha ao alocar canal VTY em ${olt.name || olt.host} (${olt.host}:${olt.port}): ${err.message || err}`
            );
            e.code = 'SSH_VTY_EXHAUSTED';
            return fail(e);
          }

          let pagingSent = false;
          let promptTimer = null;
          let fallbackTimer = null;
          let nudgeTimer2 = null;
          let sawPrompt = false;
          let sawPrivilegedHash = false;
          let sawUnprivGreater = false;
          let sawPasswordPrompt = false;

          const inspectPromptState = (cleanText) => {
            const text = String(cleanText || '');
            if (/(?:^|\n)\s*(?:Password|Enable password|Username)\s*:\s*$/i.test(text.trimEnd())) {
              sawPasswordPrompt = true;
            }
            const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
            const lastLine = lines.length ? lines[lines.length - 1] : '';
            if (PROMPT_LINE_REGEX.test(lastLine)) {
              sawPrompt = true;
              if (/#\s*$/.test(lastLine)) {
                sawPrivilegedHash = true;
                sawUnprivGreater = false;
              } else if (/>\s*$/.test(lastLine)) {
                sawUnprivGreater = true;
              }
            }
          };

          const clearInitTimers = () => {
            clearTimeout(openTimer);
            clearTimeout(nudgeTimer);
            if (nudgeTimer2) clearTimeout(nudgeTimer2);
            if (promptTimer) clearTimeout(promptTimer);
            if (fallbackTimer) clearTimeout(fallbackTimer);
          };

          const onPreInitStreamClose = () => {
            if (settled) return;
            clearInitTimers();
            const tail = stripAnsi(initBuf).trim().slice(-160);
            const e = new Error(
              `Canal VTY encerrado pela OLT ${olt.name || olt.host} (${olt.host}:${olt.port})${tail ? `: ${tail}` : ' — verifique limite de sessões VTY'}`
            );
            e.code = 'SSH_VTY_EXHAUSTED';
            fail(e);
          };
          stream.once('close', onPreInitStreamClose);

          const nudgeTimer = setTimeout(() => {
            if (!settled && !pagingSent && !stream.destroyed && stream.writable) {
              try {
                stream.write('\n');
              } catch {}
            }
          }, 1200);
          if (typeof nudgeTimer.unref === 'function') nudgeTimer.unref();

          nudgeTimer2 = setTimeout(() => {
            if (!settled && !pagingSent && !stream.destroyed && stream.writable) {
              try {
                stream.write('\n');
              } catch {}
            }
          }, 2800);
          if (typeof nudgeTimer2.unref === 'function') nudgeTimer2.unref();

          fallbackTimer = setTimeout(() => {
            if (!settled && !stream.destroyed && stream.writable) {
              if (!pagingSent) {
                pagingSent = true;
                try {
                  stream.write('terminal length 0\n');
                } catch {}
                promptTimer = setTimeout(finishInit, 1200);
              } else {
                finishInit();
              }
            }
          }, 5500);
          if (typeof fallbackTimer.unref === 'function') fallbackTimer.unref();

          const finishInit = () => {
            if (settled) return;
            settled = true;
            clearInitTimers();
            conn.removeListener('close', onPreInitConnClose);
            stream.removeListener('close', onPreInitStreamClose);
            stream.removeListener('data', onInitData);

            const tailPrompt = stripAnsi(initBuf).trim();
            inspectPromptState(tailPrompt);
            const promptDetected = Boolean(sawPrompt || PROMPT_REGEX.test(tailPrompt));
            const isUnprivGreater = Boolean(sawUnprivGreater || (/>\s*$/.test(tailPrompt) && !/#\s*$/.test(tailPrompt)));
            const isExplicitlyUnprivileged = Boolean(sawPasswordPrompt || isUnprivGreater);
            const isPrivilegedPrompt = Boolean(
              !isExplicitlyUnprivileged && (sawPrivilegedHash || /#\s*$/.test(tailPrompt))
            );
            const sess = {
              conn,
              stream,
              busy: false,
              idleTimer: null,
              credKey,
              alive: true,
              promptDetected,
              isExplicitlyUnprivileged,
              isPrivilegedPrompt
            };
            stream.on('close', () => {
              sess.alive = false;
              if (this.sessions.get(olt.id) === sess) {
                this._clearIdle(sess);
                this.sessions.delete(olt.id);
              }
            });
            conn.on('error', () => {
              sess.alive = false;
              if (this.sessions.get(olt.id) === sess) {
                this._closeSessionInstance(olt.id, sess);
              } else {
                this._destroyConn(conn, 100);
              }
            });
            conn.on('close', () => {
              sess.alive = false;
              if (this.sessions.get(olt.id) === sess) {
                this._clearIdle(sess);
                this.sessions.delete(olt.id);
              }
            });

            this.sessions.set(olt.id, sess);
            this._touchIdle(olt.id, sess);
            resolve(sess);
          };

          const onInitData = (chunk) => {
            initBuf += chunk.toString('utf8');
            const cleanInit = stripAnsi(initBuf);
            inspectPromptState(cleanInit);
            if (MORE_REGEX.test(cleanInit)) {
              try {
                stream.write(' ');
              } catch {}
            }
            if (PROMPT_REGEX.test(cleanInit)) {
              if (!pagingSent) {
                pagingSent = true;
                clearTimeout(nudgeTimer);
                if (nudgeTimer2) clearTimeout(nudgeTimer2);
                initBuf = '';
                try {
                  stream.write('terminal length 0\n');
                } catch {}
                promptTimer = setTimeout(finishInit, 1100);
              } else {
                if (promptTimer) clearTimeout(promptTimer);
                setTimeout(finishInit, 35);
              }
            }
          };

          stream.on('data', onInitData);
        });
      });

      conn.on('error', (err) => {
        clearTimeout(openTimer);
        fail(err);
      });

      conn.connect({
        host: olt.host,
        port: olt.port,
        username: creds.username,
        password: creds.password,
        readyTimeout: 12000,
        keepaliveInterval: 15000,
        keepaliveCountMax: 2,
        algorithms: {
          kex: [
            'curve25519-sha256',
            'ecdh-sha2-nistp256',
            'diffie-hellman-group14-sha256',
            'diffie-hellman-group14-sha1',
            'diffie-hellman-group1-sha1'
          ],
          cipher: [
            'aes128-ctr',
            'aes192-ctr',
            'aes256-ctr',
            'aes128-gcm@openssh.com',
            'aes256-gcm@openssh.com',
            'aes128-cbc',
            '3des-cbc'
          ]
        }
      });
    });
  }

  async _getOrOpenSession(olt, creds) {
    const credKey = `${olt.host}:${olt.port}:${creds.username}:${creds.password}`;
    const existing = this.sessions.get(olt.id);
    if (
      existing &&
      existing.alive &&
      existing.credKey === credKey &&
      existing.stream &&
      !existing.stream.destroyed &&
      existing.stream.writable
    ) {
      this._clearIdle(existing);
      return existing;
    }
    if (existing) await this.closeOltAndWait(olt.id);
    return this._openSession(olt, creds);
  }

  _runSingleCommand(sess, cmd, timeoutMs = 18000, opts = {}) {
    const { failOnTimeout = false, detectInteractiveAuthPrompt = false } = opts;
    return new Promise((resolve, reject) => {
      if (!sess.alive || !sess.stream || sess.stream.destroyed || !sess.stream.writable) {
        const closedErr = new Error('Sessão SSH encerrada');
        closedErr.beforeWrite = true;
        return reject(closedErr);
      }
      let buf = '';
      let done = false;
      let settleTimer = null;

      const cleanup = () => {
        clearTimeout(cmdTimer);
        if (settleTimer) clearTimeout(settleTimer);
        sess.stream.removeListener('data', onData);
        sess.stream.removeListener('close', onClose);
      };

      const finish = (err, val) => {
        if (done) return;
        done = true;
        cleanup();
        if (err) reject(err);
        else resolve(val);
      };

      const cmdTimer = setTimeout(() => {
        if (failOnTimeout) {
          const tErr = new Error(
            `Timeout (${Math.round(timeoutMs / 1000)}s) aguardando prompt da OLT após comando "${cmd.trim().slice(0, 60)}"`
          );
          tErr.code = 'SSH_COMMAND_TIMEOUT';
          tErr.partialOutput = cleanCommandOutput(buf, cmd);
          finish(tErr);
          return;
        }
        finish(null, cleanCommandOutput(buf, cmd));
      }, timeoutMs);

      const onClose = () => {
        finish(new Error('Conexão SSH encerrada durante comando'));
      };

      const onData = (chunk) => {
        const s = chunk.toString('utf8');
        buf += s;
        const cleanBuf = stripAnsi(buf);
        if (MORE_REGEX.test(cleanBuf)) {
          try {
            sess.stream.write(' ');
          } catch {}
        }
        if (PROMPT_REGEX.test(cleanBuf)) {
          if (settleTimer) clearTimeout(settleTimer);
          settleTimer = setTimeout(() => {
            finish(null, cleanCommandOutput(buf, cmd));
          }, 35);
          return;
        }
        if (
          detectInteractiveAuthPrompt &&
          /(?:^|\n)\s*(?:Password|Enable password|Username)\s*:\s*$/i.test(cleanBuf.trimEnd())
        ) {
          const authErr = new Error('OLT solicitou senha/enable durante comando CLI (conta sem privilégio direto).');
          authErr.code = 'SSH_UNPRIVILEGED_PROMPT';
          finish(authErr);
        }
      };

      sess.stream.on('data', onData);
      sess.stream.once('close', onClose);
      sess.stream.write(cmd.trim() + '\n');
    });
  }

  async _ensurePrivilegedSession(olt, creds, sess, commands, allowReopen = true) {
    if (!sess) return sess;
    if (sess.isExplicitlyUnprivileged === true) {
      await this.closeOltAndWait(olt.id);
      const unprivErr = new Error(
        `Conta SSH "${creds.username}" sem privilégio enable (#) em ${olt.name || olt.host} (prompt ">").`
      );
      unprivErr.code = 'SSH_UNPRIVILEGED_PROMPT';
      unprivErr.explicitUnprivileged = true;
      unprivErr.commandsSent = 0;
      unprivErr.failedCommand = String(commands?.[0] || '');
      throw unprivErr;
    }
    if (sess.promptDetected && sess.isPrivilegedPrompt !== false) {
      return sess;
    }
    // Banner/prompt ainda não foi detectado (não significa necessariamente prompt ">")
    if (sess.alive && sess.stream && !sess.stream.destroyed && sess.stream.writable) {
      try {
        const probeRaw = await this._runSingleCommand(sess, '', 4500, {
          failOnTimeout: true,
          detectInteractiveAuthPrompt: true
        });
        const cleanProbe = stripAnsi(String(probeRaw || '')).trim();
        if (/(?:^|\n)\s*(?:Password|Enable password|Username)\s*:\s*$/i.test(cleanProbe)) {
          sess.isExplicitlyUnprivileged = true;
          sess.isPrivilegedPrompt = false;
        } else if (/#\s*$/.test(cleanProbe) || PROMPT_REGEX.test(cleanProbe) && !/>\s*$/.test(cleanProbe)) {
          sess.promptDetected = true;
          sess.isExplicitlyUnprivileged = false;
          sess.isPrivilegedPrompt = true;
          this.sessions.set(olt.id, sess);
          this._touchIdle(olt.id, sess);
          return sess;
        } else if (/>\s*$/.test(cleanProbe)) {
          sess.promptDetected = true;
          sess.isExplicitlyUnprivileged = true;
          sess.isPrivilegedPrompt = false;
        }
      } catch (probeErr) {
        if (probeErr?.code === 'SSH_UNPRIVILEGED_PROMPT') {
          await this.closeOltAndWait(olt.id);
          probeErr.explicitUnprivileged = true;
          probeErr.commandsSent = 0;
          probeErr.failedCommand = String(commands?.[0] || '');
          throw probeErr;
        }
      }
    }
    if (sess.isExplicitlyUnprivileged === true) {
      await this.closeOltAndWait(olt.id);
      const unprivErr = new Error(
        `Conta SSH "${creds.username}" sem privilégio enable (#) em ${olt.name || olt.host} (prompt ">").`
      );
      unprivErr.code = 'SSH_UNPRIVILEGED_PROMPT';
      unprivErr.explicitUnprivileged = true;
      unprivErr.commandsSent = 0;
      unprivErr.failedCommand = String(commands?.[0] || '');
      throw unprivErr;
    }
    if (allowReopen) {
      await this.closeOltAndWait(olt.id);
      const reopened = await this._openSession(olt, creds);
      return this._ensurePrivilegedSession(olt, creds, reopened, commands, false);
    }
    await this.closeOltAndWait(olt.id);
    const pErr = new Error(
      `OLT ${olt.name || olt.host} não retornou prompt CLI privilegiado (#) a tempo para "${creds.username}".`
    );
    pErr.code = 'SSH_PROMPT_TIMEOUT';
    pErr.explicitUnprivileged = false;
    pErr.commandsSent = 0;
    pErr.failedCommand = String(commands?.[0] || '');
    throw pErr;
  }

  async _execBatch(olt, creds, commands, options = {}) {
    const {
      perCommandTimeoutMs = 15000,
      interCommandDelayMs = 40,
      readOnly = true,
      background = false,
      priority = background ? 'background' : 'user',
      shouldYield = null
    } = options;

    const checkYield = (partial) => {
      if (priority !== 'background' || readOnly === false) return;
      if ((typeof shouldYield === 'function' && shouldYield()) || this.hasUserWaiting(olt.id)) {
        this._bgYieldCount = (this._bgYieldCount || 0) + 1;
        throw new BackgroundYield(partial);
      }
    };

    checkYield({});
    let sess = await this._getOrOpenSession(olt, creds);
    if (options.requirePrivilegedPrompt === true && sess) {
      sess = await this._ensurePrivilegedSession(olt, creds, sess, commands, true);
    }
    const byCommand = {};
    const rawParts = [];
    let commandsSent = 0;
    let reopenedBeforeFirstCmd = false;
    sess.busy = true;
    this._clearIdle(sess);

    const hasOpModeBridge =
      Array.isArray(commands) && commands.some((c) => /\bopmode\s+bridge\b/i.test(String(c || '').trim()));
    const allowReloadDisconnect =
      String(olt?.id || '').startsWith('onu-') &&
      readOnly === false &&
      options.allowOnuReload === true &&
      hasOpModeBridge;
    let sentReload = false;
    let reloadDisconnected = false;

    try {
      for (let i = 0; i < commands.length; i++) {
        checkYield(byCommand);
        const cmd = String(commands[i] || '').trim();
        if (!cmd || cmd === 'terminal length 0') continue;
        if (!isCommandAllowedForBatch(cmd, olt, commands, options)) {
          const blkErr = new Error(`Comando bloqueado por segurança: "${cmd}"`);
          blkErr.commandsSent = commandsSent;
          blkErr.failedCommand = cmd;
          throw blkErr;
        }

        const isCopyStartup = /^copy\s+running-config/i.test(cmd);
        const cmdTimeoutMs = isCopyStartup ? Math.max(perCommandTimeoutMs, 28000) : perCommandTimeoutMs;
        const cmdOpts =
          readOnly === false
            ? { failOnTimeout: !isCopyStartup, detectInteractiveAuthPrompt: true }
            : {};

        if (/^reload$/i.test(cmd)) sentReload = true;
        try {
          let output;
          try {
            output = await this._runSingleCommand(sess, cmd, cmdTimeoutMs, cmdOpts);
            commandsSent += 1;
          } catch (firstErr) {
            if (commandsSent === 0 && !reopenedBeforeFirstCmd && firstErr && firstErr.beforeWrite) {
              reopenedBeforeFirstCmd = true;
              sess.busy = false;
              await this.closeOltAndWait(olt.id);
              sess = await this._openSession(olt, creds);
              if (options.requirePrivilegedPrompt === true && sess) {
                sess = await this._ensurePrivilegedSession(olt, creds, sess, commands, false);
              }
              sess.busy = true;
              this._clearIdle(sess);
              output = await this._runSingleCommand(sess, cmd, cmdTimeoutMs, cmdOpts);
              commandsSent += 1;
            } else {
              throw firstErr;
            }
          }
          byCommand[cmd] = output;
          rawParts.push(`# ${cmd}\n${output}`);
        } catch (err) {
          if (allowReloadDisconnect && (sentReload || /^reload$/i.test(cmd))) {
            byCommand[cmd] = '[ONU reiniciando após reload]';
            rawParts.push(`# ${cmd}\n[ONU reiniciando após reload]`);
            reloadDisconnected = true;
            this.closeOlt(olt.id);
            break;
          }
          if (err && typeof err === 'object') {
            err.commandsSent = commandsSent;
            err.failedCommand = cmd;
          }
          throw err;
        }

        if (i < commands.length - 1 && interCommandDelayMs > 0) {
          await new Promise((r) => setTimeout(r, interCommandDelayMs));
        }
      }

      return { byCommand, raw: rawParts.join('\n\n'), reloadDisconnected };
    } finally {
      sess.busy = false;
      this._touchIdle(olt.id, sess);
    }
  }

  execCommands(olt, creds, commands, options = {}) {
    for (const cmd of commands) {
      if (!isCommandAllowedForBatch(cmd, olt, commands, options)) {
        return Promise.reject(new Error(`Comando bloqueado por segurança: "${cmd}"`));
      }
    }
    if (!creds?.username || !creds?.password) {
      return Promise.reject(new Error('Credenciais SSH não configuradas ou cofre AES-256 bloqueado.'));
    }

    const { readOnly = true, background = false } = options;
    const priority = options.priority || (background ? 'background' : 'user');
    return this._enqueue(
      olt.id,
      async () => {
        try {
          return await this._execBatch(olt, creds, commands, { ...options, priority });
        } catch (err) {
          if (err instanceof BackgroundYield) {
            // Mantém sessão aberta e saudável para que a ação do usuário a reutilize na hora
            throw err;
          }
          this.closeOlt(olt.id);
          const msg = err.message || '';
          const isAuthOrBlocked = /autentica|authentication|bloqueado/i.test(msg);
          const isHardUnreachable =
            HARD_UNREACHABLE_SSH_RE.test(msg) ||
            err.code === 'SSH_CONNECT_TIMEOUT' ||
            err.code === 'ETIMEDOUT' ||
            err.code === 'EHOSTUNREACH' ||
            err.code === 'ENETUNREACH';
          if (priority !== 'background' && readOnly && !isAuthOrBlocked && !isHardUnreachable) {
            if (TRANSIENT_SSH_ERROR_RE.test(msg) || err.code === 'SSH_VTY_EXHAUSTED') {
              const jitterMs = 800 + Math.floor(Math.random() * 900);
              await new Promise((r) => setTimeout(r, jitterMs));
            }
            return await this._execBatch(olt, creds, commands, { ...options, priority });
          }
          throw err;
        }
      },
      priority
    );
  }
}

module.exports = {
  SshSessionPool,
  BackgroundYield,
  cleanCommandOutput
};
