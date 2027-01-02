const fs = require('fs');
const crypto = require('crypto');
const { XMLParser } = require('fast-xml-parser');

const DEFAULT_MASTER_PASSWORD = 'mR3m';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  parseAttributeValue: false,
  isArray: (name) => name === 'Node'
});

/**
 * Decrypts a single Base64 mRemoteNG 1.76 AES-256-GCM string.
 * Supports 16-byte or 12-byte nonces, AAD (salt+nonce / salt / none), and SHA1/SHA256 PBKDF2.
 */
function decryptAeadString(b64, password, iterations = 1000) {
  if (!b64 || typeof b64 !== 'string') return '';
  let raw;
  try {
    raw = Buffer.from(b64, 'base64');
  } catch {
    return null;
  }
  if (raw.length < 48) return null;

  const salt = raw.subarray(0, 16);
  const tag = raw.subarray(raw.length - 16);

  for (const nonceLen of [16, 12]) {
    if (16 + nonceLen + 16 > raw.length) continue;
    const nonce = raw.subarray(16, 16 + nonceLen);
    const ct = raw.subarray(16 + nonceLen, raw.length - 16);
    const aadCandidates = [Buffer.concat([salt, nonce]), null, salt];

    for (const digest of ['sha1', 'sha256']) {
      const key = crypto.pbkdf2Sync(password, salt, iterations, 32, digest);
      for (const aad of aadCandidates) {
        try {
          const dec = crypto.createDecipheriv('aes-256-gcm', key, nonce);
          if (aad) dec.setAAD(aad);
          dec.setAuthTag(tag);
          const out = Buffer.concat([dec.update(ct), dec.final()]).toString('utf8');
          return out;
        } catch {
          // try next combination
        }
      }
    }
  }
  return null;
}

/**
 * Verifies whether a candidate master password unlocks confCons.xml.
 */
function verifyMasterPassword(protectedAttr, candidatePassword, kdfIterations = 1000) {
  if (!protectedAttr) return { ok: true, isDefault: true };
  const plain = decryptAeadString(protectedAttr, candidatePassword || DEFAULT_MASTER_PASSWORD, kdfIterations);
  if (plain === 'ThisIsNotProtected' || plain === 'ThisIsProtected') {
    return { ok: true, marker: plain };
  }
  return { ok: false };
}

function parseConfCons(xmlPath, masterPassword = null) {
  if (!xmlPath || !fs.existsSync(xmlPath)) {
    return {
      error: `Arquivo confCons.xml não encontrado: ${xmlPath}`,
      domains: [],
      olts: [],
      meta: {}
    };
  }

  const xmlText = fs.readFileSync(xmlPath, 'utf8');
  const parsed = parser.parse(xmlText);
  const rootKey = Object.keys(parsed).find((k) => k.endsWith('Connections'));
  if (!rootKey) {
    return { error: 'Formato inválido de confCons.xml', domains: [], olts: [], meta: {} };
  }

  const root = parsed[rootKey];
  const kdfIterations = parseInt(root.KdfIterations || '1000', 10) || 1000;
  const protectedAttr = root.Protected || '';

  let unlocked = false;
  let needsCustomMaster = false;
  let activeMaster = DEFAULT_MASTER_PASSWORD;

  if (masterPassword) {
    const check = verifyMasterPassword(protectedAttr, masterPassword, kdfIterations);
    if (check.ok) {
      unlocked = true;
      activeMaster = masterPassword;
    }
  } else {
    const checkDefault = verifyMasterPassword(protectedAttr, DEFAULT_MASTER_PASSWORD, kdfIterations);
    if (checkDefault.ok) {
      unlocked = true;
      activeMaster = DEFAULT_MASTER_PASSWORD;
    } else if (protectedAttr) {
      needsCustomMaster = true;
    }
  }

  const domains = [];
  const olts = [];

  function walk(nodeList, parentChain, inherited) {
    if (!Array.isArray(nodeList)) return;

    for (const node of nodeList) {
      const merged = {
        Protocol: node.Protocol || inherited.Protocol || 'SSH2',
        Port: node.Port || inherited.Port || '22',
        Username: node.Username || inherited.Username || '',
        Domain: node.Domain || inherited.Domain || '',
        Password: node.Password || inherited.Password || ''
      };

      const type = node.Type || 'Connection';
      if (type === 'Container') {
        const domainId = node.ConstantID || node.Name;
        const domainEntry = {
          id: domainId,
          name: node.Name || 'Sem Domínio',
          path: [...parentChain, node.Name].join(' / '),
          childIds: []
        };
        domains.push(domainEntry);

        if (node.Node) {
          walk(node.Node, [...parentChain, node.Name], merged, domainEntry);
        }
      } else if (type === 'Connection') {
        const domainName = parentChain[parentChain.length - 1] || 'Raiz';
        let decryptedPassword = '';
        let passwordLocked = false;

        if (merged.Password) {
          if (unlocked) {
            const dec = decryptAeadString(merged.Password, activeMaster, kdfIterations);
            if (dec !== null) {
              decryptedPassword = dec;
            } else {
              passwordLocked = true;
            }
          } else {
            passwordLocked = true;
          }
        }

        const olt = {
          id: node.ConstantID || `${domainName}:${node.Name}:${node.Hostname}`,
          name: node.Name || node.Hostname || 'OLT',
          domain: domainName,
          domainPath: parentChain.join(' / '),
          host: (node.Hostname || '').trim(),
          port: parseInt(merged.Port || '22', 10) || 22,
          protocol: merged.Protocol || 'SSH2',
          username: merged.Username || '',
          descr: node.Descr || '',
          icon: node.Icon || 'PuTTY',
          hasEncryptedPassword: Boolean(merged.Password),
          passwordLocked,
          // Internal only — stripped before sending to client!
          _decryptedPassword: decryptedPassword
        };
        olts.push(olt);
      }
    }
  }

  walk(root.Node || [], [], {});

  // Link childIds into domains
  for (const dom of domains) {
    dom.childIds = olts.filter((o) => o.domain === dom.name).map((o) => o.id);
  }

  return {
    error: null,
    meta: {
      name: root.Name || 'Conexões',
      encryptionEngine: root.EncryptionEngine || 'AES',
      blockCipherMode: root.BlockCipherMode || 'GCM',
      kdfIterations,
      unlocked,
      needsCustomMaster
    },
    domains,
    olts
  };
}

module.exports = {
  parseConfCons,
  verifyMasterPassword,
  decryptAeadString
};
