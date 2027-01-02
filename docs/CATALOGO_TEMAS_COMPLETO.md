# Catálogo Completo Reaproveitável: 244 Temas de Cores & Design Tokens (Dark & Light)

> Gerado oficialmente no **ParksNM v4.0.0 (Versão Final — Open Source MIT)** para reaproveitamento direto em qualquer projeto web, desktop ou mobile.

## Contrato Universal de Design Tokens (CSS Custom Properties)

Todo tema segue o mesmo contrato mínimo de **6 cores + 3 características estruturais**, derivando automaticamente bordas, hovers e estados semânticos:

```css
:root[data-theme="TurboX_Dark"] {
  --bg-canvas:   #090B10; /* Fundo (BG) */
  --bg-surface:  #121620; /* Superfície (cards/modais/sidebar) */
  --border:      #232A3B; /* Borda derivada */
  --text-main:   #F4F6FA; /* Texto principal */
  --accent-1:    #FF6A00; /* Acento primário (CTA/foco) */
  --accent-2:    #00D4FF; /* Acento secundário (badges/telemetria) */
  --radius-md:   4px;     /* sharp:2px | crisp:4px | balanced:6px | soft:10px */
}
```

### Legenda das Características Estruturais
- **Chrome:** `precision` (bordas finas técnicas), `editorial` (respiro e leitura), `terminal` (monoespaçado/CRT), `bevel` (relevo industrial clássico).
- **Raio:** `sharp` (1–2px), `crisp` (3–5px), `balanced` (6–8px), `soft` (10–14px).
- **Fundo (`canvas`):** `dots`, `grid`, `blueprint`, `crosshair`, `scanlines`, `paper`, `bevel`.

## Parte 1: Assinatura ParksNM & TurboX (11)

| # | ID | Tema | Modo | Fundo (BG) | Superfície | Borda | Texto | Acento 1 | Acento 2 | Perfil (Chrome/Raio/Fundo) | Conceito & Uso |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `Parks_Atelier` | **Obsidiana & Cobre** | Dark | `#08090C` | `#12151C` | `#323439` | `#F4EFE8` | `#E8833A` | `#38BDF8` | precision / crisp / dots | Obsidiana forjada com cobre polido • Assinatura oficial ParksNM |
| 2 | `TurboX_Dark` | **TurboX Dark** | Dark | `#090B10` | `#121620` | `#32353F` | `#F4F6FA` | `#FF6A00` | `#00D4FF` | precision / crisp / grid | Assinatura TurboX: grafite profundo com laranja-turbo e ciano fibra óptica |
| 3 | `TurboX_Light` | **TurboX Light** | Light | `#F4F7FB` | `#FFFFFF` | `#D4D5D8` | `#111827` | `#EA580C` | `#0284C7` | precision / crisp / grid | Assinatura TurboX Claro: superfície nítida diurna com laranja-turbo e azul fibra |
| 4 | `NOC_Carbon` | **NOC Carbon** | Dark | `#080A0E` | `#0D1016` | `#2C2F35` | `#E8EDF4` | `#10B981` | `#38BDF8` | precision / crisp / grid | Console NOC carbono de precisão • Verde esmeralda cirúrgico |
| 5 | `Oceano_Optico` | **Oceano Óptico** | Dark | `#070E17` | `#0C1624` | `#2C3642` | `#F4F8FB` | `#38BDF8` | `#38BDF8` | precision / balanced / grid | Azul abissal de precisão com fibra ciano-esmeralda |
| 6 | `Nevoa_Optica` | **Névoa Óptica (Claro)** | Light | `#EAF2F7` | `#F8FBFC` | `#CED4D8` | `#0E2236` | `#2F77B4` | `#0284C7` | precision / balanced / grid | Superfície clara limpa com cobalto técnico |
| 7 | `Telecom_Blueprint` | **Blueprint Engenharia** | Dark | `#071222` | `#0C1C34` | `#2B3A50` | `#E6F4FF` | `#38D9F5` | `#38BDF8` | precision / sharp / blueprint | Prancheta técnica em azul-prússia |
| 8 | `Carbon_Laser` | **Fibra & Grafite** | Dark | `#0F1215` | `#15191D` | `#32373B` | `#E7EDF2` | `#10D990` | `#38BDF8` | precision / crisp / crosshair | Carbono escovado e laser esmeralda |
| 9 | `Volcanic_Brass` | **Mogno & Latão** | Dark | `#131010` | `#1B1616` | `#393432` | `#F2EBE0` | `#DFA84E` | `#38BDF8` | editorial / balanced / dots | Basalto quente para turnos longos |
| 10 | `Slate_Indigo` | **Ardósia & Cobalto** | Dark | `#111621` | `#181F2D` | `#363C49` | `#EBF0F8` | `#5B8DEF` | `#38BDF8` | precision / crisp / grid | Ardósia arquitetônica de alto contraste |
| 11 | `OLED_Black` | **OLED Puro (Refinado)** | Dark | `#000000` | `#09090C` | `#29292C` | `#F1F1F4` | `#E4E4E7` | `#38BDF8` | precision / crisp / dots | Preto absoluto com geometria técnica |

## Parte 2: Instrumentos & Terminais Retrô (4)

| # | ID | Tema | Modo | Fundo (BG) | Superfície | Borda | Texto | Acento 1 | Acento 2 | Perfil (Chrome/Raio/Fundo) | Conceito & Uso |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 12 | `Phosphor_CRT` | **Terminal Fósforo P31** | Dark | `#040906` | `#08130C` | `#233329` | `#C8F7D8` | `#39FF88` | `#38BDF8` | terminal / sharp / scanlines | Osciloscópio CRT verde fósforo P31 |
| 13 | `Amber_Oscilloscope` | **Osciloscópio Âmbar P3** | Dark | `#0C0804` | `#150F08` | `#352D21` | `#FCE4BD` | `#FFB020` | `#38BDF8` | terminal / sharp / crosshair | Instrumento retrô de bancada âmbar |
| 14 | `Gruvbox_Forge` | **Gruvbox Hardware** | Dark | `#1D2021` | `#282828` | `#43413B` | `#EBDBB2` | `#FABD2F` | `#38BDF8` | bevel / crisp / dots | Paleta terrosa retrô de bancada |
| 15 | `Win_Industrial` | **Console Telecom 2000** | Light | `#C6CCD2` | `#DDE1E6` | `#B8BDC2` | `#121820` | `#0B4F8A` | `#0284C7` | bevel / sharp / bevel | Estação industrial clássica com relevo |

## Parte 3: Temas Escuros Clássicos & Famosos (Dark) (66)

| # | ID | Tema | Modo | Fundo (BG) | Superfície | Borda | Texto | Acento 1 | Acento 2 | Perfil (Chrome/Raio/Fundo) | Conceito & Uso |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 16 | `Cyber_Cyan` | **Cyber Cyan (UNM)** | Dark | `#05151E` | `#081F2C` | `#243E49` | `#CFFAFE` | `#06B6D4` | `#38BDF8` | terminal / sharp / crosshair | Console ciano de alta telemetria |
| 17 | `Tokyo_Night` | **Tokyo Night (UNM)** | Dark | `#16161E` | `#1A1B26` | `#313443` | `#C0CAF5` | `#7AA2F7` | `#38BDF8` | precision / crisp / dots | Índigo noturno inspirado em editores clássicos |
| 18 | `Nord` | **Nord (UNM)** | Dark | `#242933` | `#2E3440` | `#484D59` | `#E5E9F0` | `#88C0D0` | `#38BDF8` | precision / crisp / dots | Azul polar nórdico de contraste suave |
| 19 | `Catppuccin_Mocha` | **Catppuccin Mocha (UNM)** | Dark | `#181825` | `#1E1E2E` | `#37384A` | `#CDD6F4` | `#CBA6F7` | `#38BDF8` | precision / balanced / dots | Pastel escuro suave com lavanda |
| 20 | `Dracula` | **Dracula (UNM)** | Dark | `#21222C` | `#282A36` | `#454750` | `#F8F8F2` | `#BD93F9` | `#38BDF8` | precision / crisp / grid | Grafite arroxeado de alto contraste |
| 21 | `Monokai` | **Monokai (UNM)** | Dark | `#1E1F1C` | `#272822` | `#44453F` | `#F8F8F2` | `#A6E22E` | `#38BDF8` | precision / crisp / grid | Carvão oliva com destaque lima vibrante |
| 22 | `One_Dark` | **One Dark (UNM)** | Dark | `#21252B` | `#282C34` | `#3E434B` | `#C6CDDA` | `#61AFEF` | `#38BDF8` | precision / crisp / dots | Cinza-ardósia equilibrado com azul vivo |
| 23 | `Solarized_Dark` | **Solarized Dark** | Dark | `#00212B` | `#002B36` | `#153C45` | `#93A1A1` | `#268BD2` | `#38BDF8` | precision / crisp / crosshair | Azul-Petróleo Precisão (Ethan Schoonover) |
| 24 | `GitHub_Dark` | **GitHub Dark Default** | Dark | `#010409` | `#0D1117` | `#2B3036` | `#E6EDF3` | `#58A6FF` | `#38BDF8` | precision / balanced / dots | Contraste Neutro GitHub Moderno |
| 25 | `Rose_Pine` | **Rosé Pine** | Dark | `#12101A` | `#191724` | `#353341` | `#E0DEF4` | `#EBBCBA` | `#38BDF8` | precision / soft / dots | Roxo Aveludado & Dourado Suave |
| 26 | `Catppuccin_Frappe` | **Catppuccin Frappé** | Dark | `#232634` | `#303446` | `#454A5F` | `#C6D0F5` | `#BABBF1` | `#38BDF8` | precision / soft / dots | Slate Pastel Suave com Lavanda |
| 27 | `Catppuccin_Macchiato` | **Catppuccin Macchiato** | Dark | `#181926` | `#24273A` | `#3B3F54` | `#CAD3F5` | `#8AADF4` | `#38BDF8` | precision / soft / dots | Contrastes Suaves Indigo & Azul |
| 28 | `Kanagawa` | **Kanagawa Wave** | Dark | `#16161D` | `#1F1F28` | `#39393C` | `#DCD7BA` | `#7E9CD8` | `#38BDF8` | precision / balanced / grid | Azul Profundo Japonês & Ouro Onda |
| 29 | `Everforest_Dark` | **Everforest Dark** | Dark | `#232A2E` | `#2D353B` | `#44494B` | `#D3C6AA` | `#A7C080` | `#38BDF8` | precision / balanced / dots | Verde Musgo & Contraste Confortável |
| 30 | `Night_Owl` | **Night Owl** | Dark | `#010E1A` | `#011627` | `#1F3242` | `#D6DEEB` | `#82AAFF` | `#38BDF8` | precision / balanced / crosshair | Noturno Indigo (Sarah Drasner) |
| 31 | `Ayu_Dark` | **Ayu Dark** | Dark | `#05070A` | `#0B0E14` | `#24272B` | `#BFBDB6` | `#E6B450` | `#38BDF8` | precision / crisp / dots | Preto Grafite & Âmbar Vibrante |
| 32 | `Tokyo_Night_Storm` | **Tokyo Night Storm** | Dark | `#1A1E2E` | `#24283B` | `#3A3F55` | `#C0CAF5` | `#7AA2F7` | `#38BDF8` | precision / balanced / grid | Neon Azul Cobalto & Púrpura Suave |
| 33 | `Amethyst_Dark` | **Amethyst Dark (UNM)** | Dark | `#160B28` | `#1E1035` | `#3C2E51` | `#F3E8FF` | `#A855F7` | `#38BDF8` | precision / balanced / dots | Violeta profundo com destaque ametista |
| 34 | `Emerald_Dark` | **Emerald Dark (UNM)** | Dark | `#0C1913` | `#12241C` | `#2D4238` | `#D1FAE5` | `#10B981` | `#38BDF8` | precision / crisp / grid | Verde floresta escuro para monitoramento |
| 35 | `Midnight_Blue` | **Midnight Blue (UNM)** | Dark | `#0A0F1D` | `#0F172A` | `#2F3647` | `#F1F5F9` | `#3B82F6` | `#38BDF8` | precision / crisp / blueprint | Azul meia-noite de operação contínua |
| 36 | `Dark_Modern` | **Dark Modern (UNM)** | Dark | `#181818` | `#1E1E1E` | `#393939` | `#DCDCDC` | `#0E639C` | `#38BDF8` | precision / crisp / grid | Estação escura inspirada em IDE desktop |
| 37 | `Dark_Old` | **Dark Old (UNM)** | Dark | `#1C1C1E` | `#242426` | `#3D3D3F` | `#D7D7DC` | `#374B69` | `#38BDF8` | bevel / sharp / bevel | Cinza metálico clássico com relevo industrial |
| 38 | `Designbyte_Dark` | **Designbyte Dark (UNM)** | Dark | `#121214` | `#18181B` | `#36373A` | `#F0F3F6` | `#10B981` | `#38BDF8` | precision / balanced / dots | Grafite neutro com acento esmeralda |
| 39 | `Graphite` | **Graphite (UNM)** | Dark | `#18191C` | `#202124` | `#3C3D40` | `#E8EAED` | `#4285F4` | `#38BDF8` | precision / balanced / dots | Grafite limpo com azul primário |
| 40 | `High_Contrast_Dark` | **High Contrast Dark (UNM)** | Dark | `#000000` | `#0A0A0A` | `#2C2C2C` | `#FFFFFF` | `#00E676` | `#38BDF8` | terminal / sharp / crosshair | Contraste máximo com verde sinal |
| 41 | `Nubank_Dark` | **Nubank Dark (UNM)** | Dark | `#100A18` | `#160F22` | `#352F40` | `#F4F0FA` | `#9333EA` | `#38BDF8` | precision / soft / dots | Berinjela escura com destaque roxo |
| 42 | `dark` | **UNM Dark Clássico** | Dark | `#16171A` | `#1E2024` | `#393C40` | `#E2E6EC` | `#3B82F6` | `#38BDF8` | bevel / sharp / grid | Escuro tradicional da console UNM2000 |
| 43 | `OLED_Pitch_Black` | **OLED / Pitch Black** | Dark | `#000000` | `#0F0F0F` | `#313131` | `#FFFFFF` | `#3B82F6` | `#10B981` | precision / crisp / dots | Preto absoluto AMOLED, contraste infinito e economia de energia |
| 44 | `Gruvbox_Dark` | **Gruvbox Dark** | Dark | `#282828` | `#3C3836` | `#554F47` | `#EBDBB2` | `#FABD2F` | `#FE8019` | bevel / crisp / dots | Retrô quente carvão-marrom com mostarda e laranja queimado |
| 45 | `SynthWave_84` | **SynthWave '84** | Dark | `#262335` | `#241B2F` | `#433B4C` | `#FFFFFF` | `#FF7EDB` | `#36F9F6` | terminal / crisp / grid | Roxo anos 80 retrofuturista com neon magenta e ciano |
| 46 | `Kanagawa_Dark` | **Kanagawa** | Dark | `#1F1F28` | `#2A2A37` | `#434249` | `#DCD7BA` | `#7E9CD8` | `#E46876` | editorial / balanced / dots | Azul-tinta sumi-e, ocre e cereja inspirados em Hokusai |
| 47 | `Cobalt2` | **Cobalt2** | Dark | `#193549` | `#122738` | `#334554` | `#FFFFFF` | `#FFC600` | `#0088FF` | precision / crisp / grid | Azul-cobalto saturado cortado por amarelo brilhante |
| 48 | `Vesper` | **Vesper** | Dark | `#101010` | `#1C1C1C` | `#3C3C3C` | `#FFFFFF` | `#FFC799` | `#99FFE4` | precision / crisp / dots | Preto ultraminimalista com pêssego e menta essenciais |
| 49 | `Cyberpunk_2077` | **Cyberpunk 2077** | Dark | `#0D0E15` | `#1A1C29` | `#393A45` | `#F4F4F4` | `#FCEE09` | `#00F0FF` | terminal / sharp / crosshair | Industrial agressivo com amarelo ácido e ciano elétrico |
| 50 | `Vampire_Crimson` | **Vampire Crimson** | Dark | `#120B0E` | `#1E1318` | `#3A2F33` | `#E8D8DC` | `#DC143C` | `#8B0000` | editorial / crisp / dots | Preto-vinho gótico dramático com carmesim intenso |
| 51 | `Matrix_Hacker` | **Matrix Hacker** | Dark | `#000000` | `#081408` | `#073510` | `#00FF41` | `#008F11` | `#00FF41` | terminal / sharp / scanlines | Preto absoluto com verde fósforo CRT monocromático |
| 52 | `Amber_Terminal` | **Amber Terminal** | Dark | `#120C04` | `#1F1608` | `#3E2C07` | `#FFB000` | `#FF8C00` | `#FFD27F` | terminal / sharp / scanlines | Monitores monocromáticos âmbar dos anos 80 |
| 53 | `Horizon_Dark` | **Horizon Dark** | Dark | `#1C1E26` | `#232530` | `#3C3E48` | `#D5D8DA` | `#E95678` | `#FAB795` | precision / balanced / dots | Vinho-grafite com paleta quente de pôr do sol coral |
| 54 | `Poimandres` | **Poimandres** | Dark | `#1B1E28` | `#252B37` | `#404752` | `#E4F0FB` | `#5DE4C7` | `#ADD7FF` | precision / crisp / dots | Ardósia minimalista com destaque semântico menta e gelo |
| 55 | `Oxocarbon_Dark` | **Oxocarbon Dark** | Dark | `#161616` | `#262626` | `#434343` | `#F2F4F8` | `#FF7EB6` | `#33B1FF` | precision / sharp / grid | IBM Carbon: grafite rigoroso com magenta e azul elétrico |
| 56 | `Shades_of_Purple` | **Shades of Purple** | Dark | `#2D2B55` | `#1E1E3F` | `#3E3E5A` | `#FFFFFF` | `#FAD000` | `#FF628C` | precision / balanced / dots | Roxo real profundo contrastado por ouro e rosa forte |
| 57 | `Espresso_Coffee` | **Espresso Coffee** | Dark | `#1B1410` | `#2A1F1A` | `#463B35` | `#EFE6DD` | `#D4A373` | `#C07A50` | editorial / balanced / dots | Marrom-café torrado com creme, caramelo e cobre |
| 58 | `Zenburn` | **Zenburn** | Dark | `#3F3F3F` | `#4F4F4F` | `#636361` | `#DCDCCC` | `#F0DFAF` | `#CC9393` | editorial / crisp / dots | Cinza-oliva fosco de baixo contraste anti-fadiga ocular |
| 59 | `Andromeda` | **Andromeda** | Dark | `#23262E` | `#2B303B` | `#434651` | `#D5CED9` | `#00E8C6` | `#EE5D43` | precision / crisp / grid | Azul-carvão com ciano e coral super saturados |
| 60 | `Palenight` | **Palenight** | Dark | `#292D3E` | `#32374D` | `#42475F` | `#A6ACCD` | `#C792EA` | `#89DDFF` | precision / balanced / dots | Roxo-ardósia Material com lavanda e azul-céu suaves |
| 61 | `Noctis` | **Noctis** | Dark | `#051B29` | `#0B293B` | `#254050` | `#C5CDD3` | `#E4B781` | `#49E9A6` | precision / balanced / crosshair | Azul-petróleo profundo equilibrado por dourado e turquesa |
| 62 | `Jellybeans` | **Jellybeans** | Dark | `#151515` | `#1F1F1F` | `#3B3B38` | `#E8E8D3` | `#CF6A4C` | `#99AD6A` | precision / crisp / dots | Preto-carvão pontuado por pigmentos doces e saturados |
| 63 | `Tomorrow_Night` | **Tomorrow Night** | Dark | `#1D1F21` | `#282A2E` | `#3E4043` | `#C5C8C6` | `#81A2BE` | `#B294BB` | precision / crisp / dots | Cinza neutro clássico com azul e lavanda sóbrios |
| 64 | `Gotham` | **Gotham** | Dark | `#0A0F14` | `#111920` | `#243338` | `#98D1CE` | `#2AA889` | `#D26937` | precision / sharp / grid | Azul-petróleo noir com ciano esverdeado e laranja queimado |
| 65 | `Srcery` | **Srcery** | Dark | `#1C1B19` | `#2D2C29` | `#4A463F` | `#FCE8C3` | `#EF2F27` | `#FBB829` | bevel / crisp / dots | Carvão com pigmentos vermelho tijolo e amarelo ocre |
| 66 | `Moonfly` | **Moonfly** | Dark | `#080808` | `#121212` | `#2A2A2A` | `#BDBDBD` | `#80A0FF` | `#36C692` | precision / crisp / dots | Preto de alto contraste com safira e esmeralda puros |
| 67 | `Iceberg_Dark` | **Iceberg Dark** | Dark | `#161821` | `#1E2132` | `#363848` | `#C6C8D1` | `#84A0C6` | `#A093C7` | precision / balanced / dots | Azul-acinzentado frio elegante com gelo e violeta |
| 68 | `Tundra` | **Tundra** | Dark | `#111827` | `#1F2937` | `#3B4450` | `#E5E7EB` | `#FBCFE8` | `#BAE6FD` | editorial / soft / dots | Azul-noite com tons foscos suaves de pêssego e azul-bebê |
| 69 | `GitHub_Dark_Dark` | **GitHub Dark** | Dark | `#0D1117` | `#161B22` | `#2F343C` | `#C9D1D9` | `#58A6FF` | `#3FB950` | precision / balanced / dots | Grafite frio corporativo com semântica extremamente limpa |
| 70 | `Discord_Dark_Onyx` | **Discord Dark (Onyx)** | Dark | `#313338` | `#2B2D31` | `#44464A` | `#DBDEE1` | `#5865F2` | `#23A559` | precision / balanced / dots | Cinza-chumbo suave marcado pelo blurple e verde online |
| 71 | `Spotify_Dark` | **Spotify Dark** | Dark | `#121212` | `#181818` | `#383838` | `#FFFFFF` | `#1DB954` | `#B3B3B3` | precision / soft / dots | Carvão focado em conteúdo com verde vibrante único |
| 72 | `Linear_Dark` | **Linear Dark** | Dark | `#08090A` | `#111214` | `#313234` | `#F7F8F8` | `#5E6AD2` | `#8A8F98` | precision / crisp / dots | Grafite ultraminimalista com bordas de 1px e índigo preciso |
| 73 | `Arc_Dark` | **Arc Dark** | Dark | `#2F343F` | `#383C4A` | `#4E525F` | `#D3DAE3` | `#5294E2` | `#4084D6` | precision / crisp / dots | Cinza-azulado clássico do Linux desktop, limpo e funcional |
| 74 | `Breeze_Dark` | **Breeze Dark** | Dark | `#232629` | `#31363B` | `#4C5054` | `#EFF0F1` | `#3DAEE9` | `#1D99F3` | precision / crisp / grid | Cinza-carvão KDE Plasma com azul-ciano nítido |
| 75 | `Adwaita_Dark` | **Adwaita Dark** | Dark | `#1E1E1E` | `#242424` | `#434343` | `#FFFFFF` | `#3584E4` | `#62A0EA` | precision / balanced / dots | Cinza-neutro GNOME livre de ruído visual |
| 76 | `Brutalist_Dark` | **Brutalist Dark** | Dark | `#000000` | `#141414` | `#353535` | `#FFFFFF` | `#FFEB00` | `#FF0033` | bevel / sharp / grid | Preto e branco absolutos cortados por amarelo e vermelho secos |
| 77 | `Steampunk_Dark` | **Steampunk Dark** | Dark | `#1A1410` | `#2B211A` | `#453A30` | `#E6D5B8` | `#C88A3B` | `#B85D3B` | bevel / crisp / dots | Bronze escuro e couro com latão e cobre vitorianos |
| 78 | `Spacegray` | **Spacegray** | Dark | `#2B303B` | `#343D46` | `#485059` | `#C0C5CE` | `#BF616A` | `#8FA1B3` | precision / crisp / dots | Cinza-espacial fosco minimalista com terracota e aço |
| 79 | `Challenger_Deep` | **Challenger Deep** | Dark | `#1E1C31` | `#2B2846` | `#41425D` | `#CBE3E7` | `#63F2F1` | `#FF8080` | precision / balanced / dots | Roxo espacial profundo com ciano neon e coral brilhante |
| 80 | `LaserWave` | **LaserWave** | Dark | `#27212E` | `#332B3D` | `#504958` | `#FFFFFF` | `#EB64B9` | `#40B4C4` | terminal / crisp / grid | Roxo-uva com rosa laser e azul elétrico estilo outrun |
| 81 | `Moonlight` | **Moonlight** | Dark | `#212337` | `#2F334D` | `#444965` | `#C8D3F5` | `#82AAFF` | `#C099FF` | precision / balanced / dots | Índigo escuro com azul-céu e lilás luminosos |

## Parte 4: Temas Claros Clássicos & Editoriais (Light) (63)

| # | ID | Tema | Modo | Fundo (BG) | Superfície | Borda | Texto | Acento 1 | Acento 2 | Perfil (Chrome/Raio/Fundo) | Conceito & Uso |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 82 | `Swiss_Paper` | **Editorial Suíço** | Light | `#EBE7DF` | `#F8F6F1` | `#D0CECA` | `#171717` | `#C83E2B` | `#0284C7` | editorial / sharp / paper | Papel quente e vermelho sinalético |
| 83 | `Nordic_Lab` | **Laboratório Ártico** | Light | `#E6EDF3` | `#F5F8FB` | `#CCD1D6` | `#132030` | `#1D4ED8` | `#0284C7` | precision / crisp / dots | Porcelana fria com cobalto técnico |
| 84 | `Matcha_Draft` | **Caderno Botânico** | Light | `#E5EBE2` | `#F3F6F0` | `#CCD1CA` | `#1A291F` | `#217346` | `#0284C7` | editorial / balanced / paper | Linho sálvia para leitura descansada |
| 85 | `Solar_Copper` | **Pergaminho & Cobre** | Light | `#EAE1D0` | `#F7F1E5` | `#D2CBC0` | `#2A1F16` | `#B84A1E` | `#0284C7` | editorial / crisp / crosshair | Areia quente com tinta bronze e cobre |
| 86 | `GitHub_Light` | **GitHub Light Default** | Light | `#F6F8FA` | `#FFFFFF` | `#D7D7D8` | `#1F2328` | `#0969DA` | `#0284C7` | editorial / balanced / paper | Editorial Claro GitHub Alta Legibilidade |
| 87 | `Rose_Pine_Dawn` | **Rosé Pine Dawn** | Light | `#F2E9E1` | `#FAF4ED` | `#DDD7D8` | `#575279` | `#D7827E` | `#0284C7` | editorial / soft / paper | Editorial Creme Rosado Suave |
| 88 | `Gruvbox_Light` | **Gruvbox Light** | Light | `#F2E5BC` | `#FBF1C7` | `#D9D0AD` | `#3C3836` | `#B57614` | `#0284C7` | editorial / crisp / paper | Retrô Quente em Papel Âmbar |
| 89 | `Solarized_Light` | **Solarized Light (UNM)** | Light | `#EEE8D5` | `#FDF6E3` | `#DCDACC` | `#475B62` | `#268BD2` | `#0284C7` | editorial / crisp / paper | Creme clássico de baixo cansaço visual |
| 90 | `Catppuccin_Latte` | **Catppuccin Latte (UNM)** | Light | `#E6E9EF` | `#EFF1F5` | `#D2D4DC` | `#4C4F69` | `#8839EF` | `#0284C7` | editorial / balanced / dots | Claro suave com acento violeta |
| 91 | `Designbyte` | **Designbyte Light (UNM)** | Light | `#FFFFFF` | `#F6F8F7` | `#CDD2D0` | `#14231C` | `#10B981` | `#0284C7` | precision / balanced / dots | Branco menta com esmeralda nítido |
| 92 | `High_Contrast_Light` | **High Contrast Light (UNM)** | Light | `#F8F8F8` | `#FFFFFF` | `#D1D1D1` | `#000000` | `#0000D2` | `#0284C7` | editorial / sharp / grid | Preto no branco com azul absoluto |
| 93 | `Light` | **Light (UNM)** | Light | `#FFFFFF` | `#F5F7FA` | `#CED2D8` | `#1E293B` | `#1877F2` | `#0284C7` | precision / crisp / grid | Superfície limpa com azul cobalto |
| 94 | `Light_Modern` | **Light Modern (UNM)** | Light | `#FFFFFF` | `#F3F3F3` | `#CCCCCC` | `#18181B` | `#0066B8` | `#0284C7` | precision / crisp / dots | Interface desktop clara estilo Fluent |
| 95 | `Light_Old` | **Light Old (UNM)** | Light | `#F8F8F8` | `#EEEEEE` | `#C9C9C9` | `#1E1E1E` | `#4682B4` | `#0284C7` | bevel / sharp / bevel | Cinza clássico com borda chanfrada |
| 96 | `Nubank` | **Nubank Light (UNM)** | Light | `#FFFFFF` | `#F8F6FA` | `#D1CDD6` | `#201030` | `#820AD1` | `#0284C7` | editorial / soft / dots | Claro suavizado com destaque violeta |
| 97 | `gray` | **UNM Gray Original** | Light | `#FFFFFF` | `#EFEFEF` | `#C7C7C7` | `#0F0F0F` | `#006699` | `#0284C7` | bevel / sharp / bevel | Console UNM clássica em cinza aço |
| 98 | `green` | **UNM Green Original** | Light | `#E3E8E9` | `#C6D4D5` | `#A5B1B2` | `#0F1414` | `#5C5C91` | `#0284C7` | bevel / sharp / bevel | Console UNM original verde-ardósia |
| 99 | `GitHub_Light_Light` | **GitHub Light** | Light | `#FFFFFF` | `#F6F8FA` | `#D0D3D5` | `#24292F` | `#0969DA` | `#1A7F37` | precision / balanced / dots | Branco puro corporativo de máxima clareza |
| 100 | `Tokyo_Night_Day` | **Tokyo Night Day** | Light | `#E1E2E7` | `#D0D5E3` | `#B4C0DD` | `#3760BF` | `#2E7DE9` | `#9854F1` | precision / crisp / grid | Cinza-azulado claro nítido com índigo e roxo |
| 101 | `One_Light` | **One Light** | Light | `#FAFAFA` | `#F0F0F1` | `#CFCFD2` | `#383A42` | `#4078F2` | `#A626A4` | precision / crisp / dots | Branco-gelo neutro equilibrado, par claro do One Dark |
| 102 | `Nord_Light_Snow_Storm` | **Nord Light (Snow Storm)** | Light | `#ECEFF4` | `#E5E9F0` | `#C4C8D0` | `#2E3440` | `#5E81AC` | `#88C0D0` | precision / crisp / dots | Branco-neve azulado sereno com azul-aço ártico |
| 103 | `Everforest_Light` | **Everforest Light** | Light | `#FDF6E3` | `#F4F0D9` | `#D9D8C6` | `#5C6A72` | `#8DA101` | `#F85552` | editorial / balanced / paper | Bege-palha suave com verde-floresta orgânico |
| 104 | `Ayu_Light` | **Ayu Light** | Light | `#FAFAFA` | `#F3F4F5` | `#D8DADB` | `#5C6166` | `#FF9940` | `#399EE6` | precision / crisp / dots | Off-white minimalista com laranja brilhante e azul limpo |
| 105 | `PaperColor_Light` | **PaperColor Light** | Light | `#EEEEEE` | `#E4E4E4` | `#C7C7C7` | `#444444` | `#005F87` | `#D7005F` | editorial / crisp / paper | Branco-papel com azul-caneta e magenta de anotações reais |
| 106 | `Alabaster` | **Alabaster** | Light | `#F7F7F7` | `#EFEFEF` | `#C4C4C4` | `#000000` | `#434343` | `#7A3E9D` | editorial / sharp / dots | Minimalismo extremo que destaca apenas o essencial |
| 107 | `Quiet_Light` | **Quiet Light** | Light | `#F5F5F5` | `#EAEAEA` | `#C9C9C9` | `#333333` | `#7A3E9D` | `#448C27` | editorial / balanced / dots | Branco-lavanda sutil com roxo e verde tranquilos |
| 108 | `Bluloco_Light` | **Bluloco Light** | Light | `#F9F9F9` | `#EFEFEF` | `#CECED0` | `#383A42` | `#0098DD` | `#D52753` | precision / crisp / dots | Branco-cinza limpo com acentos saturados de leitura rápida |
| 109 | `Material_Light` | **Material Light** | Light | `#FFFFFF` | `#F5F5F5` | `#CFCFCF` | `#212121` | `#3F51B5` | `#E91E63` | precision / balanced / dots | Branco puro estruturado por elevação com índigo e rosa |
| 110 | `macOS_Aqua_Light` | **macOS Aqua Light** | Light | `#FFFFFF` | `#F5F5F7` | `#CECED0` | `#1D1D1F` | `#0071E3` | `#86868B` | precision / soft / dots | Cinza-prata refinado com azul-sistema Apple |
| 111 | `Windows_95_Classic` | **Windows 95 Classic** | Light | `#C0C0C0` | `#DFDFDF` | `#B7B7B7` | `#000000` | `#000080` | `#008080` | bevel / sharp / bevel | Prata nostálgico com azul-marinho e bordas 3D chanfradas |
| 112 | `Frutiger_Aero` | **Frutiger Aero** | Light | `#F0F8FF` | `#E0F2FE` | `#BACEDC` | `#0F2942` | `#00A8E8` | `#70E000` | precision / soft / dots | Estética otimista anos 2000 com azul-céu e verde-grama |
| 113 | `Sepia_Kindle_Paper` | **Sepia Kindle Paper** | Light | `#F4ECD8` | `#E9DEC3` | `#CFC3AA` | `#5B4636` | `#8C5A3C` | `#A67C52` | editorial / balanced / paper | Bege de livro físico para leitura longa sem cansaço |
| 114 | `Notion_Light` | **Notion Light** | Light | `#FFFFFF` | `#F7F6F3` | `#D4D3D0` | `#37352F` | `#2EAADC` | `#EB5757` | editorial / balanced / dots | Branco editorial produtivo com grafite quente e tags suaves |
| 115 | `Swiss_Bauhaus` | **Swiss Bauhaus** | Light | `#F8F8F6` | `#EAEAE6` | `#C3C3C0` | `#111111` | `#E63946` | `#1D3557` | editorial / sharp / grid | Branco-gesso rigoroso com cores primárias puras |
| 116 | `Kawaii_Pastel` | **Kawaii Pastel** | Light | `#FFF9FB` | `#FFEBF2` | `#E1CED5` | `#5A4A52` | `#FF85B3` | `#85D7FF` | editorial / soft / dots | Branco-leite delicado com rosa chiclete e azul-bebê |
| 117 | `Matcha_Light` | **Matcha Light** | Light | `#F4F7F0` | `#E6EDE0` | `#C5CEBF` | `#2F3E28` | `#6B8E23` | `#A0522D` | editorial / balanced / paper | Branco-esverdeado orgânico com chá matcha e terra |
| 118 | `Sakura_Cherry_Blossom` | **Sakura Cherry Blossom** | Light | `#FFF5F7` | `#FFE4EA` | `#DEC2C9` | `#4A2530` | `#F472B6` | `#9D174D` | editorial / soft / dots | Branco-rosado inspirado nas cerejeiras japonesas |
| 119 | `Kanagawa_Lotus` | **Kanagawa Lotus** | Light | `#F2ECBC` | `#E5DDB0` | `#CBC4A2` | `#545464` | `#4D699B` | `#C84053` | editorial / balanced / paper | Creme japonês com índigo, laca vermelha e ocre |
| 120 | `Night_Owl_Light` | **Night Owl Light** | Light | `#FBFBFB` | `#F0F0F0` | `#D0D0D4` | `#403F53` | `#994CC3` | `#0C969B` | precision / balanced / dots | Branco suave com roxo e turquesa bem contrastados |
| 121 | `Horizon_Bright` | **Horizon Bright** | Light | `#FDF0ED` | `#FADAD1` | `#D2B8B2` | `#1C1E26` | `#DA103F` | `#F77D26` | editorial / balanced / dots | Branco quente luminoso com pêssego e coral |
| 122 | `Oxocarbon_Light` | **Oxocarbon Light** | Light | `#FFFFFF` | `#F4F4F4` | `#CCCCCC` | `#161616` | `#0F62FE` | `#EE5396` | precision / sharp / grid | IBM Carbon claro com azul-cobalto e magenta vibrantes |
| 123 | `Flexoki_Light` | **Flexoki Light** | Light | `#FFFCF0` | `#F2F0E5` | `#C9C8BE` | `#100F0F` | `#205EA6` | `#AF3029` | editorial / crisp / paper | Papel-tinta quente inspirado em canetas-tinteiro |
| 124 | `Modus_Operandi` | **Modus Operandi** | Light | `#FFFFFF` | `#F0F0F0` | `#C5C5C5` | `#000000` | `#0031A9` | `#721045` | precision / sharp / dots | Projetado para acessibilidade extrema WCAG AAA |
| 125 | `Iceberg_Light` | **Iceberg Light** | Light | `#E8E9EC` | `#DCDFE7` | `#BEC1CB` | `#33374C` | `#2D539E` | `#7759B4` | precision / balanced / dots | Cinza-azulado frio com azul-marinho e roxo-ardósia |
| 126 | `Tomorrow_Light` | **Tomorrow Light** | Light | `#FFFFFF` | `#EFEFEF` | `#D2D2D2` | `#4D4D4C` | `#4271AE` | `#8959A8` | precision / crisp / dots | Branco puro clássico com cores primárias equilibradas |
| 127 | `Selenized_Light` | **Selenized Light** | Light | `#FBF3DB` | `#ECE3CC` | `#D0CDBB` | `#53676D` | `#0072D4` | `#D2212D` | editorial / crisp / paper | Creme calibrado para contraste uniforme entre acentos |
| 128 | `Pencil_Light` | **Pencil Light** | Light | `#F1F1F1` | `#E6E6E6` | `#C8C8C8` | `#424242` | `#008EC4` | `#C30771` | editorial / crisp / paper | Branco-caderno com grafite e azul-caneta |
| 129 | `Monochrome_E_Ink` | **Monochrome E-Ink** | Light | `#F4F4F4` | `#E5E5E5` | `#BFBFBF` | `#111111` | `#333333` | `#666666` | editorial / sharp / paper | Zero saturação, simulando tela de tinta eletrônica |
| 130 | `Terracotta_Desert` | **Terracotta Desert** | Light | `#FAF3EB` | `#F0E2D2` | `#D2C2B3` | `#4A3228` | `#C85A32` | `#2A9D8F` | editorial / balanced / paper | Areia-clara quente com terracota e azul-turquesa |
| 131 | `Scandinavian_Minimal` | **Scandinavian Minimal** | Light | `#F9F9F8` | `#EFEFEA` | `#CCCCC7` | `#2B2B2A` | `#8C7A6B` | `#5C6B73` | editorial / balanced / dots | Branco-gelo com madeira clara e cinza-pedra |
| 132 | `Minty_Clinical` | **Minty Clinical** | Light | `#F5FCFA` | `#E6F7F2` | `#C1D5D0` | `#163A34` | `#10B981` | `#0EA5E9` | precision / balanced / dots | Branco-fresco com verde-menta e azul clínico limpo |
| 133 | `Lavender_Mist` | **Lavender Mist** | Light | `#F7F5FA` | `#ECE8F5` | `#CAC5D5` | `#312642` | `#7C3AED` | `#A78BFA` | editorial / soft / dots | Branco-lilás etéreo com roxo-ameixa frio |
| 134 | `Citrus_Lemon` | **Citrus Lemon** | Light | `#FFFDF2` | `#FFF8D6` | `#DCD5B4` | `#3B351A` | `#EAB308` | `#F97316` | editorial / balanced / dots | Branco-creme energizante com limão e tangerina |
| 135 | `Oceanic_Light` | **Oceanic Light** | Light | `#F0F9FA` | `#DFF2F5` | `#B9D0D4` | `#0E3440` | `#0284C7` | `#0D9488` | precision / balanced / dots | Branco-espuma costeiro com turquesa e azul-marinho |
| 136 | `Vintage_Newspaper` | **Vintage Newspaper** | Light | `#EFECE1` | `#E3DFD0` | `#C0BCB0` | `#1F1F1D` | `#9E2A2B` | `#335C67` | editorial / sharp / paper | Cinza-jornal clássico com preto-tinta e vermelho-carimbo |
| 137 | `Neobrutalism_Light` | **Neobrutalism Light** | Light | `#FFFDF5` | `#FFFFFF` | `#D1D1D1` | `#000000` | `#FFDE00` | `#FF6B9E` | bevel / sharp / grid | Bordas pretas marcadas, sombras duras e cores pop |
| 138 | `Glassmorphism_Light` | **Glassmorphism Light** | Light | `#F0F4F8` | `#FFFFFF` | `#D7D8DC` | `#1E293B` | `#6366F1` | `#EC4899` | precision / soft / dots | Superfícies claras translúcidas com índigo e rosa |
| 139 | `Neumorphism_Light` | **Neumorphism Light** | Light | `#E0E5EC` | `#E0E5EC` | `#C5CBD4` | `#4A5568` | `#4F46E5` | `#38B2AC` | precision / soft / dots | Cinza uniforme com relevo suave e índigo/turquesa |
| 140 | `Breeze_Light` | **Breeze Light** | Light | `#EFF0F1` | `#FCFCFC` | `#D5D5D6` | `#232629` | `#3DAEE9` | `#1D99F3` | precision / crisp / grid | Cinza-gelo KDE Plasma com azul-celeste limpo |
| 141 | `Adwaita_Light` | **Adwaita Light** | Light | `#FAFAFA` | `#FFFFFF` | `#D9DADB` | `#2E3436` | `#3584E4` | `#1C71D8` | precision / balanced / dots | Branco-cinza GNOME com azul-safira sem distrações |
| 142 | `Arc_Light` | **Arc Light** | Light | `#F5F6F7` | `#FFFFFF` | `#E2E3E5` | `#5C616C` | `#5294E2` | `#4084D6` | precision / crisp / dots | Branco puro com cinza-claro e azul-aço clássico Linux |
| 143 | `Stripe_Light` | **Stripe Light** | Light | `#FFFFFF` | `#F6F9FC` | `#CCD3DA` | `#0A2540` | `#635BFF` | `#00D4FF` | precision / balanced / dots | Corporativo SaaS refinado com índigo vibrante e ciano |
| 144 | `Linear_Light` | **Linear Light** | Light | `#FFFFFF` | `#F7F8F9` | `#CECFD0` | `#111214` | `#5E6AD2` | `#6B7280` | precision / crisp / dots | Minimalismo extremo com linhas finas e índigo preciso |

## Parte 5: Temas Escuros Raros & Conceituais (Dark) (50)

| # | ID | Tema | Modo | Fundo (BG) | Superfície | Borda | Texto | Acento 1 | Acento 2 | Perfil (Chrome/Raio/Fundo) | Conceito & Uso |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 145 | `Alucard_Vampirico` | **Alucard Vampírico** | Dark | `#0D0A0B` | `#1A1215` | `#372F30` | `#E8DFD5` | `#9B111E` | `#C5A059` | editorial / crisp / dots | Obsidiana aristocrática com vermelho-sangue seco e ouro velho |
| 146 | `Eldritch_Abyss` | **Eldritch Abyss** | Dark | `#060D0C` | `#0D1C1A` | `#263634` | `#C2D6D1` | `#2EE59D` | `#7B42BC` | terminal / crisp / crosshair | Verde-abissal lovecraftiano com ciano-fúngico e violeta |
| 147 | `Cassette_Futurism` | **Cassette Futurism** | Dark | `#1C1E21` | `#292C30` | `#424445` | `#DCD7C9` | `#33FF66` | `#FF6B2B` | bevel / sharp / scanlines | Grafite industrial anos 70/80 com verde CRT e laranja |
| 148 | `Dieselpunk` | **Dieselpunk** | Dark | `#141210` | `#241F1B` | `#3D3731` | `#D4C8B8` | `#B86F35` | `#D9A036` | bevel / sharp / grid | Preto-óleo queimado com ferro enferrujado e latão fosco |
| 149 | `Biopunk` | **Biopunk** | Dark | `#170B12` | `#26131E` | `#412E39` | `#E6D3DC` | `#9EF01A` | `#D96B8A` | terminal / crisp / dots | Vinho-orgânico escuro com verde-ácido mutagênico |
| 150 | `Bioluminescent_Trench` | **Bioluminescent Trench** | Dark | `#020814` | `#06142E` | `#22324B` | `#D1E8FF` | `#00F5D4` | `#9B5DE5` | precision / balanced / grid | Azul-fossa-marinha com ciano neon e lilás água-viva |
| 151 | `Volcanic_Obsidian` | **Volcanic Obsidian** | Dark | `#111010` | `#1F1C1C` | `#3B3737` | `#E5E0DC` | `#FF4500` | `#FF8C00` | precision / sharp / dots | Preto-basalto fosco cortado por laranja-magma |
| 152 | `Art_Deco_Noir` | **Art Deco Noir** | Dark | `#0B0E11` | `#151B20` | `#343739` | `#F0E6D2` | `#D4AF37` | `#0F5257` | editorial / sharp / grid | Verniz anos 20 com ouro-champanhe e esmeralda escuro |
| 153 | `Baroque_Chiaroscuro` | **Baroque Chiaroscuro** | Dark | `#160F0C` | `#261B16` | `#433731` | `#F2E5D5` | `#B8860B` | `#800020` | editorial / balanced / dots | Marrom-sombra Caravaggio com ouro velho e carmesim |
| 154 | `Aztec_Obsidian` | **Aztec Obsidian** | Dark | `#101211` | `#1C211E` | `#383C37` | `#E6E2D3` | `#00A896` | `#E09F3E` | precision / sharp / grid | Vulcânico com turquesa-jade e ouro-sol mesoamericano |
| 155 | `Egyptian_Tomb` | **Egyptian Tomb** | Dark | `#0A1128` | `#121E42` | `#323B56` | `#F4EBD0` | `#D4AF37` | `#C89B3C` | editorial / crisp / dots | Lápis-lazúli noturno com ouro-faraônico e areia sombria |
| 156 | `Copper_Obsidian` | **Copper Obsidian** | Dark | `#14171A` | `#1F2429` | `#3A3F44` | `#E2E6EA` | `#C87547` | `#4E9F8B` | precision / crisp / grid | Ardósia escura com cobre polido e pátina verde-azinhavre |
| 157 | `Damascus_Steel` | **Damascus Steel** | Dark | `#121417` | `#1E2229` | `#393D44` | `#DCE1E8` | `#6C8EAD` | `#9AA5B1` | precision / sharp / crosshair | Camadas metálicas de cinza-aço e azul-têmpera frio |
| 158 | `Velvet_Bordeaux` | **Velvet Bordeaux** | Dark | `#17090D` | `#291017` | `#452D34` | `#F0DFE4` | `#800F2F` | `#E0A899` | editorial / balanced / dots | Preto-vinho sofisticado com bordô profundo e ouro-rosé |
| 159 | `Dark_Academia` | **Dark Academia** | Dark | `#1A1614` | `#28221E` | `#423C36` | `#E3D9C6` | `#4A5D4E` | `#B89B5E` | editorial / balanced / paper | Mogno de biblioteca antiga com verde-musgo e dourado |
| 160 | `Lo_Fi_Rainy_Night` | **Lo-Fi Rainy Night** | Dark | `#131624` | `#1E2236` | `#373B50` | `#D4D8F0` | `#F4A261` | `#9D8DF1` | editorial / soft / dots | Azul-marinho abafado com âmbar de poste e lilás-neblina |
| 161 | `Liminal_Backrooms_Night` | **Liminal Backrooms Night** | Dark | `#1A1A10` | `#292919` | `#42412F` | `#D9D6B8` | `#C9B842` | `#6E6D4F` | terminal / sharp / grid | Oliva-escuro com amarelo-fluorescente inquietante |
| 162 | `Absinthe_Green_Fairy` | **Absinthe (Green Fairy)** | Dark | `#09140E` | `#12261B` | `#2F4338` | `#E0F2E9` | `#7AE582` | `#C0C8C4` | precision / crisp / dots | Verde-garrafa quase preto com verde-anis brilhante |
| 163 | `Poison_Dart_Frog` | **Poison Dart Frog** | Dark | `#0A0B0E` | `#151821` | `#34373F` | `#F0F4F8` | `#0055FF` | `#FFE600` | precision / sharp / grid | Preto-azeviche com cobalto elétrico e amarelo alerta |
| 164 | `Alchemy_Lab` | **Alchemy Lab** | Dark | `#141214` | `#242024` | `#3F3B3D` | `#E6E0D8` | `#E3B505` | `#C83E37` | editorial / crisp / dots | Fuligem escura com enxofre dourado e cinábrio |
| 165 | `Tarot_Esoteric` | **Tarot Esoteric** | Dark | `#0F0E1D` | `#1C1A33` | `#3A374A` | `#EFE8D8` | `#E6B800` | `#8E44AD` | editorial / balanced / dots | Índigo místico com dourado-estrelado e ameixa profunda |
| 166 | `Jazz_Club_1950` | **Jazz Club 1950** | Dark | `#171311` | `#261F1C` | `#433C38` | `#F5EFE6` | `#D4A359` | `#A62639` | editorial / balanced / dots | Marrom-fumaça com latão-trompete e veludo carmesim |
| 167 | `Chernobyl_Geiger` | **Chernobyl Geiger** | Dark | `#16181A` | `#232629` | `#3C4043` | `#D8DEE3` | `#00B4D8` | `#FFD100` | terminal / sharp / crosshair | Chumbo industrial com azul-Cherenkov e amarelo-perigo |
| 168 | `Deep_Space_Nebula` | **Deep Space Nebula** | Dark | `#07060F` | `#121024` | `#302E42` | `#E6E6FA` | `#FF007F` | `#00E5FF` | precision / balanced / dots | Vácuo espacial com magenta-cósmico e ciano estelar |
| 169 | `Cursed_Grimoire` | **Cursed Grimoire** | Dark | `#140F0E` | `#211917` | `#3A3230` | `#D6CFC7` | `#8A1C1C` | `#9E9589` | editorial / crisp / paper | Couro carbonizado com vermelho-sangue e prata apagada |
| 170 | `Viking_Runes` | **Viking Runes** | Dark | `#121517` | `#1E2326` | `#393E41` | `#E0E4E8` | `#74B3CE` | `#E06D38` | bevel / sharp / grid | Ferro forjado com azul-gelo nórdico e brasa de fogueira |
| 171 | `Samurai_Lacquer` | **Samurai Lacquer** | Dark | `#0D0C0C` | `#1C1919` | `#3A3735` | `#F2ECE4` | `#C1121F` | `#A67C52` | editorial / sharp / dots | Laca japonesa preta com seda carmesim e bronze escuro |
| 172 | `Swamp_Witch` | **Swamp Witch** | Dark | `#0E140F` | `#19241B` | `#333E33` | `#D4DEC9` | `#6B8E23` | `#9B5DE5` | editorial / balanced / dots | Verde-pântano profundo com turfa e roxo cogumelo |
| 173 | `Oil_Spill_Iridescent` | **Oil Spill Iridescent** | Dark | `#0B0C10` | `#161821` | `#33363E` | `#E8ECF2` | `#00C49A` | `#C738BD` | precision / crisp / grid | Asfalto molhado com reflexos petróleo verde-água e magenta |
| 174 | `Plague_Doctor` | **Plague Doctor** | Dark | `#141412` | `#22221E` | `#3C3C37` | `#DDDAD0` | `#6B8E78` | `#B5944E` | editorial / crisp / dots | Couro envelhecido com sálvia medicinal e latão oxidado |
| 175 | `Submarine_Sonar` | **Submarine Sonar** | Dark | `#0C1414` | `#142222` | `#2D3D3C` | `#C4E0DC` | `#00FF88` | `#FF3B30` | terminal / sharp / crosshair | Casco naval escuro com verde-radar e vermelho-emergência |
| 176 | `Noir_Detective` | **Noir Detective** | Dark | `#0A0A0A` | `#171717` | `#353535` | `#F0F0F0` | `#FF5722` | `#757575` | editorial / sharp / dots | Preto e branco noir cortado por um único acento laranja-brasa |
| 177 | `Ukiyo_e_Midnight` | **Ukiyo-e Midnight** | Dark | `#0F1A2B` | `#192A45` | `#37455A` | `#F2E9D8` | `#D64933` | `#E2B753` | editorial / balanced / dots | Índigo japonês tradicional com vermelhão-laca e ouro |
| 178 | `Blood_Moon` | **Blood Moon** | Dark | `#12131A` | `#1E202B` | `#393B46` | `#E2E4EC` | `#D90429` | `#8D99AE` | precision / crisp / dots | Carvão-azulado noturno com vermelho-eclipse e cinza-lunar |
| 179 | `Petrified_Forest` | **Petrified Forest** | Dark | `#171A19` | `#242927` | `#3E4340` | `#DCE0DC` | `#D48C29` | `#6A8D73` | editorial / balanced / dots | Ardósia fóssil com âmbar-resina e verde-líquen |
| 180 | `Necromancer` | **Necromancer** | Dark | `#0E1012` | `#191D21` | `#36393D` | `#E6E8E6` | `#39FF14` | `#94A3B8` | terminal / sharp / crosshair | Preto sombrio com verde espectral e marfim |
| 181 | `Cathedral_Stained_Glass` | **Cathedral Stained Glass** | Dark | `#0E0D12` | `#1A1821` | `#38363D` | `#F2EFE9` | `#E0115F` | `#0F52BA` | editorial / crisp / grid | Chumbo de vitral gótico iluminado por rubi e safira |
| 182 | `Solarpunk_Night` | **Solarpunk Night** | Dark | `#0D1B16` | `#162E25` | `#334A40` | `#E8F5E9` | `#00E5A0` | `#F4D35E` | precision / balanced / dots | Floresta noturna bioluminescente com dourado solar |
| 183 | `Arcade_1982` | **Arcade 1982** | Dark | `#050505` | `#121212` | `#333333` | `#FFFFFF` | `#FF0000` | `#0055FF` | terminal / sharp / scanlines | Moldura de fliperama clássico com cores RGB puras |
| 184 | `Dark_Chocolate_Chili` | **Dark Chocolate & Chili** | Dark | `#1C110D` | `#2E1C16` | `#4A3933` | `#F7EDE2` | `#D62828` | `#F4A261` | editorial / balanced / dots | Cacau 90% intenso com pimenta caiena e baunilha |
| 185 | `Phantom_Opera` | **Phantom Opera** | Dark | `#0D0B0E` | `#1C181E` | `#3B383C` | `#FAF9F6` | `#B22222` | `#C9A227` | editorial / crisp / dots | Sombra teatral com porcelana branca e cortina rubi |
| 186 | `Brutalist_Asphalt` | **Brutalist Asphalt** | Dark | `#1A1A1A` | `#262626` | `#444444` | `#FFFFFF` | `#FFCC00` | `#808080` | bevel / sharp / grid | Asfalto molhado com amarelo faixa-de-trânsito |
| 187 | `Synth_Goth` | **Synth-Goth** | Dark | `#0B090F` | `#171221` | `#342F3E` | `#E6E1F0` | `#7F00FF` | `#C0C0C0` | precision / crisp / grid | Preto gótico fosco com ultravioleta intenso e cromo |
| 188 | `Haunted_Mansion` | **Haunted Mansion** | Dark | `#14171A` | `#21262B` | `#3B4045` | `#D8E0E5` | `#4ECDC4` | `#7F5539` | editorial / crisp / dots | Cinza-névoa escuro com ciano-ectoplasma e madeira antiga |
| 189 | `Espresso_Brass` | **Espresso & Brass** | Dark | `#16100C` | `#241B15` | `#413731` | `#F0E6DC` | `#B87333` | `#D4AF37` | editorial / balanced / dots | Torra escura com cobre polido e latão clássico |
| 190 | `Carbon_Fiber_Racing` | **Carbon Fiber Racing** | Dark | `#111214` | `#1D1F22` | `#3B3D40` | `#F4F5F7` | `#E10600` | `#9CA3AF` | precision / sharp / grid | Fibra automotiva com vermelho-corrida italiano e titânio |
| 191 | `Wasteland_Mad_Max` | **Wasteland Mad Max** | Dark | `#1A130F` | `#2B2019` | `#453A32` | `#E8D8C8` | `#D95D39` | `#C29B61` | bevel / sharp / dots | Ferrugem pós-apocalíptica com areia queimada |
| 192 | `Astral_Projection` | **Astral Projection** | Dark | `#0E0A1F` | `#191236` | `#363052` | `#EBE6FF` | `#B388FF` | `#80D8FF` | precision / soft / dots | Roxo-ébano profundo com lavanda etérea e brilho estelar |
| 193 | `Kintsugi_Dark` | **Kintsugi Dark** | Dark | `#141312` | `#211F1D` | `#3D3B38` | `#EBE8E1` | `#D4AF37` | `#8C857B` | editorial / crisp / dots | Cerâmica preta reparada com veios de ouro puro |
| 194 | `Cthulhu_Deep_Sea` | **Cthulhu Deep Sea** | Dark | `#071112` | `#0F2124` | `#293B3E` | `#C8DEDE` | `#2A9D8F` | `#6D597A` | precision / crisp / crosshair | Petróleo oceânico com verde-alga abissal e roxo-tentáculo |

## Parte 6: Temas Claros Raros & Conceituais (Light) (50)

| # | ID | Tema | Modo | Fundo (BG) | Superfície | Borda | Texto | Acento 1 | Acento 2 | Perfil (Chrome/Raio/Fundo) | Conceito & Uso |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 195 | `Herbarium_Botanica` | **Herbarium Botânica** | Light | `#F5F0E6` | `#EBE3D3` | `#CCC4B6` | `#3D3830` | `#7A8B71` | `#9B7E9E` | editorial / balanced / paper | Papel-creme envelhecido com sálvia e lavanda seca |
| 196 | `Salar_de_Uyuni` | **Salar de Uyuni** | Light | `#F7FAFC` | `#EDF4F8` | `#CAD3DA` | `#2B3D4F` | `#63B3ED` | `#F687B3` | precision / soft / dots | Branco-sal espelhado com azul-céu e rosa-flamingo |
| 197 | `Rococo_Versailles` | **Rococo Versailles** | Light | `#FAF7F0` | `#F2ECE0` | `#D4CDC2` | `#4A4238` | `#89CFF0` | `#E6B8B8` | editorial / soft / paper | Marfim-palácio com azul-pastel real e blush dourado |
| 198 | `Art_Nouveau` | **Art Nouveau** | Light | `#F4EFE1` | `#E8DFC8` | `#C7C1AC` | `#2E382E` | `#2A7B76` | `#D4A03C` | editorial / balanced / paper | Pergaminho claro com verde-pavão e mostarda-dourado |
| 199 | `Greek_Cyclades` | **Greek Cyclades** | Light | `#FFFFFF` | `#F2F6FA` | `#CBD1DB` | `#1A2B4C` | `#0057B8` | `#D90368` | precision / crisp / dots | Branco-cal mediterrâneo com azul-Egeu e buganvília |
| 200 | `Renaissance_Fresco` | **Renaissance Fresco** | Light | `#F3ECE1` | `#E6DCCB` | `#C7BDAF` | `#3B2F2F` | `#A63A3A` | `#2B547E` | editorial / crisp / paper | Gesso antigo com vermelho-Veneza e azul-ultramarino |
| 201 | `Mid_Century_Modern` | **Mid-Century Modern** | Light | `#F7F5F0` | `#EAE6DC` | `#C8C4BC` | `#2B2B2B` | `#6B8E23` | `#D95D39` | editorial / crisp / grid | Anos 50 quente com verde-abacate e laranja queimado |
| 202 | `Memphis_Milano` | **Memphis Milano** | Light | `#FAFAFA` | `#FFFFFF` | `#D4D4D4` | `#111111` | `#FF2A85` | `#00D2D3` | bevel / sharp / grid | Papel pop anos 80 com rosa-choque e ciano geométrico |
| 203 | `Risograph_Print` | **Risograph Print** | Light | `#F8F6F0` | `#EFECE3` | `#C9C9C9` | `#1D2B53` | `#FF48B0` | `#0078BF` | editorial / crisp / paper | Impressão risográfica com rosa-fluo e azul-soja |
| 204 | `Blueprint_Inverted` | **Blueprint Inverted** | Light | `#F7FAFF` | `#EBF2FF` | `#C3CEE0` | `#0F2952` | `#0052CC` | `#DE350B` | precision / sharp / blueprint | Branco técnico de engenharia com cianótipo e revisão |
| 205 | `Porcelain_Delft` | **Porcelain Delft** | Light | `#FCFDFF` | `#F0F4FA` | `#CAD2DE` | `#1B365D` | `#1E4D8C` | `#7A99C2` | editorial / balanced / dots | Louça holandesa brilhante com azul-cobalto artesanal |
| 206 | `Travertine_Stone` | **Travertine Stone** | Light | `#F4EFEA` | `#E8E0D8` | `#C9C1B9` | `#3E362E` | `#A68A64` | `#7F5539` | editorial / crisp / paper | Calcário arquitetônico com areia quente e bronze escuro |
| 207 | `Terrazzo` | **Terrazzo** | Light | `#F2F0EC` | `#E6E2DC` | `#C6C3BE` | `#333533` | `#C85A32` | `#E0A458` | editorial / balanced / dots | Cimento polido pontuado por terracota e mostarda |
| 208 | `Washi_Paper` | **Washi Paper** | Light | `#F9F7F2` | `#F0ECE1` | `#CBC8BF` | `#222222` | `#BC002D` | `#595959` | editorial / sharp / paper | Fibra japonesa artesanal com sumi e vermelho-carimbo |
| 209 | `Mother_of_Pearl` | **Mother of Pearl** | Light | `#FAF9FB` | `#F2EFF5` | `#D1CED6` | `#3D3A4B` | `#E2A9BE` | `#A3D9C9` | editorial / soft / dots | Madrepérola iridescente com reflexos rosa e menta |
| 210 | `Solarpunk_Day` | **Solarpunk Day** | Light | `#FAF8EF` | `#F0ECE0` | `#CACBBF` | `#1F362B` | `#2E933C` | `#E9B44C` | editorial / balanced / paper | Creme ensolarado otimista com folha vibrante e dourado |
| 211 | `Cloudpunk_Sky_City` | **Cloudpunk Sky City** | Light | `#F5F9FC` | `#E8F1F8` | `#C5CFD8` | `#243447` | `#F48C72` | `#3A86FF` | precision / balanced / dots | Branco-nuvem etéreo com pêssego e azul-aeronáutico |
| 212 | `Cottagecore` | **Cottagecore** | Light | `#FCF9EE` | `#F3EDD8` | `#D3CDB9` | `#423B2B` | `#C84B31` | `#5D8233` | editorial / soft / paper | Amarelo-manteiga rural com vermelho-xadrez e verde-prado |
| 213 | `Light_Academia` | **Light Academia** | Light | `#F7F3E9` | `#ECE5D5` | `#CBC4B7` | `#362F2D` | `#7A3E3E` | `#4A5D4E` | editorial / balanced / paper | Marfim de livro clássico com tinta-sépia e bordô |
| 214 | `Wes_Anderson_Pastel` | **Wes Anderson Pastel** | Light | `#FAF3E8` | `#F2E4D3` | `#D1C3B5` | `#3B2F2F` | `#E88D96` | `#7FB6A4` | editorial / balanced / dots | Creme cinematográfico com rosa-Budapeste e menta |
| 215 | `Y2K_Chrome` | **Y2K Chrome** | Light | `#F4F6FA` | `#E6EAF2` | `#C2C6D0` | `#1E2433` | `#5C85D6` | `#A37CF0` | precision / soft / grid | Prateado anos 2000 com azul-gelo metálico e lilás |
| 216 | `Vaporwave_Mallsoft` | **Vaporwave Mallsoft** | Light | `#F5EFE6` | `#EAE0D5` | `#CBC1BB` | `#3D3447` | `#FF71CE` | `#01CDFE` | editorial / balanced / grid | Mármore-bege nostálgico com rosa-neon suave e ciano |
| 217 | `Liminal_Poolrooms` | **Liminal Poolrooms** | Light | `#F4F8F9` | `#E4EFF2` | `#C1D0D3` | `#234047` | `#26C6DA` | `#80DEEA` | precision / sharp / grid | Azulejo branco surrealista com turquesa-cloro brilhante |
| 218 | `Alchemist_Parchment` | **Alchemist Parchment** | Light | `#F5ECD7` | `#E8DAB8` | `#C9BB9E` | `#3A2E25` | `#B8332A` | `#2A4D8C` | editorial / crisp / paper | Velino amarelado com cinábrio, azul-lápis e ouro |
| 219 | `Tarot_Sun` | **Tarot Sun** | Light | `#FFFBF0` | `#F7EED6` | `#D6CCB6` | `#3D3122` | `#E09F1F` | `#C85A32` | editorial / balanced / paper | Marfim radiante com dourado-solar e terracota |
| 220 | `Matcha_Yuzu` | **Matcha & Yuzu** | Light | `#F7F9F2` | `#EBF0E1` | `#C9CFBF` | `#2C3623` | `#739E35` | `#F2C94C` | editorial / balanced / dots | Branco-cremoso com matcha e amarelo cítrico |
| 221 | `Parisian_Patisserie` | **Parisian Patisserie** | Light | `#FDF8F5` | `#F7ECE6` | `#D8CBC7` | `#4A3737` | `#A7C9A5` | `#E57A96` | editorial / soft / dots | Creme-macaron refinado com pistache e framboesa |
| 222 | `Nordic_Hygge` | **Nordic Hygge** | Light | `#F7F6F2` | `#ECEAE4` | `#CBC9C5` | `#333538` | `#7A8B99` | `#B59E84` | editorial / balanced / paper | Branco-lã aconchegante com madeira-pinho e azul-cinza |
| 223 | `Moroccan_Riad` | **Moroccan Riad** | Light | `#FAF7F2` | `#F0E9DE` | `#CDC7BD` | `#2E2A25` | `#0055A4` | `#E6A817` | editorial / crisp / dots | Estuque branco com azul-Majorelle intenso e açafrão |
| 224 | `Venetian_Carnival` | **Venetian Carnival** | Light | `#FAF8F5` | `#F0ECE4` | `#CDC7C2` | `#2B2129` | `#6A0DAD` | `#D4AF37` | editorial / balanced / dots | Porcelana de máscara veneziana com roxo-real e ouro |
| 225 | `Retro_Polaroid` | **Retro Polaroid** | Light | `#F7F5EE` | `#EBE8DD` | `#C9C6BD` | `#2E2D2B` | `#4EA8DE` | `#E66465` | editorial / crisp / paper | Branco-borda vintage com ciano desbotado e vermelho retrô |
| 226 | `Zen_Rock_Garden` | **Zen Rock Garden** | Light | `#EFEFEF` | `#E3E3E3` | `#C4C4C4` | `#363836` | `#6B7B5E` | `#8C8C8C` | editorial / sharp / paper | Cascalho branco rastelado com musgo e pedra contemplativa |
| 227 | `Impressionist_Monet` | **Impressionist Monet** | Light | `#F5F7F2` | `#E8EEE2` | `#C7CEC3` | `#2E3B33` | `#7C9885` | `#9F86C0` | editorial / soft / paper | Tela pictórica com verde-nenúfar e lilás-ponte |
| 228 | `Arctic_Glacier` | **Arctic Glacier** | Light | `#F5FAFC` | `#E6F2F7` | `#BFCED5` | `#102A3A` | `#00A8CC` | `#005082` | precision / crisp / grid | Branco-gelo puro com ciano-glacial e azul-fenda |
| 229 | `Desert_Mirage` | **Desert Mirage** | Light | `#FAF2E8` | `#F0E1D1` | `#D2C2B3` | `#4A352A` | `#E08E79` | `#45B7B8` | editorial / balanced / paper | Areia queimada de sol com rosa-poeira e turquesa-oásis |
| 230 | `Birch_Forest` | **Birch Forest** | Light | `#F8F7F4` | `#ECEAE3` | `#CAC8C2` | `#2D2E2C` | `#D4A338` | `#6E7370` | editorial / crisp / paper | Casca de bétula com carvão e dourado-outono |
| 231 | `Coral_Reef_Daylight` | **Coral Reef Daylight** | Light | `#F2FAFA` | `#E2F4F4` | `#BDD3D4` | `#133C42` | `#FF6B6B` | `#2EC4B6` | precision / balanced / dots | Espuma tropical com coral-vivo e água-marinha |
| 232 | `Mushroom_Forager` | **Mushroom Forager** | Light | `#F6F2E9` | `#EAE2D3` | `#CBC2B4` | `#3B3128` | `#E09F3E` | `#588157` | editorial / balanced / paper | Creme florestal com cantarelo e verde-samambaia |
| 233 | `Chalkboard_Dust` | **Chalkboard Dust** | Light | `#F2F4F5` | `#E5E9EB` | `#C6CBCD` | `#384247` | `#6495ED` | `#F08080` | editorial / crisp / paper | Cinza-giz claro com azul e rosa em tom suave |
| 234 | `Linen_Clay` | **Linen & Clay** | Light | `#F6F2EC` | `#EAE3D8` | `#CBC4B9` | `#3D352E` | `#B86B52` | `#7D746B` | editorial / balanced / paper | Linho cru artesanal com argila e grafite suave |
| 235 | `Swiss_Alpine_Lodge` | **Swiss Alpine Lodge** | Light | `#F9F9F9` | `#EEEEEE` | `#C9CACA` | `#222624` | `#D52B1E` | `#2D5A27` | precision / crisp / dots | Branco-neve alpino com vermelho suíço e verde-pinheiro |
| 236 | `Lavender_Provence` | **Lavender Provence** | Light | `#F7F5FA` | `#EBE6F2` | `#CBC6D3` | `#3B3345` | `#8E7CC3` | `#D9C579` | editorial / soft / paper | Branco-giz provençal com lavanda e amarelo-palha |
| 237 | `Espresso_Crema` | **Espresso Crema** | Light | `#FAF5F0` | `#EFE6DC` | `#CEC3B9` | `#362419` | `#8C583A` | `#C68B59` | editorial / balanced / paper | Leite vaporizado com torra clara e canela aromática |
| 238 | `Vintage_Botanical_Atlas` | **Vintage Botanical Atlas** | Light | `#F4EFE2` | `#E8DFCC` | `#C7C1B0` | `#2F362F` | `#3E6B5C` | `#C97B84` | editorial / crisp / paper | Enciclopédia botânica com verde-cobre e rosa-desbotado |
| 239 | `Origami_Studio` | **Origami Studio** | Light | `#FFFFFF` | `#F4F4F4` | `#CDCDCD` | `#1A1A1A` | `#E63946` | `#1D3557` | precision / sharp / dots | Dobradura nítida com acentos geométricos vermelho e azul |
| 240 | `Stained_Glass_Daylight` | **Stained Glass Daylight** | Light | `#FAFAFC` | `#EFEFF5` | `#CACAD1` | `#23232E` | `#C9184A` | `#1D4ED8` | precision / crisp / grid | Luz natural com cinza-chumbo, rubi e safira |
| 241 | `Brutalist_Concrete_Light` | **Brutalist Concrete Light** | Light | `#E5E5E5` | `#D6D6D6` | `#B3B3B3` | `#141414` | `#FF5500` | `#404040` | bevel / sharp / grid | Concreto arquitetônico com preto-estêncil e laranja-segurança |
| 242 | `Cherry_Blossom_Mist` | **Cherry Blossom Mist** | Light | `#FCF7F8` | `#F5E9EC` | `#D6C8CC` | `#4A3339` | `#F2A2B8` | `#8C5E58` | editorial / soft / dots | Porcelana rosada com pétala delicada e marrom-tronco |
| 243 | `Alabaster_Olive` | **Alabaster & Olive** | Light | `#F7F5F0` | `#EBE7DD` | `#CAC7BD` | `#33362B` | `#6B7A41` | `#C47451` | editorial / balanced / paper | Mármore quente com azeitona mediterrânea e terracota |
| 244 | `Kintsugi_Light` | **Kintsugi Light** | Light | `#F7F5F0` | `#ECE8DF` | `#CAC6BE` | `#2E2C28` | `#C9A227` | `#8C8881` | editorial / crisp / dots | Porcelana clara reparada com dourado-metálico e pedra |
