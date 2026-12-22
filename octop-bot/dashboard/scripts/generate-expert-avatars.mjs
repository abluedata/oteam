// Run with node scripts/generate-expert-avatars.mjs. Static SVGs are also used
// outside React by the expert catalog, so keep each file self-contained.
import { writeFileSync } from "node:fs";

const palette = {
  sky: ["#a1f6ff", "#2ca7ff", "#2050cc", "#c1edff"],
  ocean: ["#97edff", "#337df7", "#273eb3", "#cddfff"],
  iris: ["#bcdcff", "#7765ff", "#432bbf", "#ddd8ff"],
  grape: ["#f3caff", "#a369f7", "#6533bf", "#ebd8ff"],
  mint: ["#a3ffeb", "#1cc9b0", "#007e85", "#bcf5e8"],
  jade: ["#caffda", "#31ca88", "#007367", "#ccf5e0"],
  lagoon: ["#befaff", "#1db7d5", "#006298", "#c3efff"],
  tangerine: ["#ffe6a2", "#ff9048", "#c64a27", "#ffdfc6"],
  mango: ["#fff4a5", "#ffb42f", "#d56c16", "#ffedc0"],
  coral: ["#ffd1b6", "#fe7261", "#c33156", "#ffdbd8"],
  rose: ["#ffd7ea", "#fa75ab", "#ba377d", "#ffdeee"],
  steel: ["#c2f0ff", "#7094c5", "#273677", "#d6e3fb"],
};

const star = "M0 -10Q1.6 -1.7 10 0Q1.6 1.7 0 10Q-1.6 1.7 -10 0Q-1.6 -1.7 0 -10";
const eyes = {
  beam: '<rect x="-5" y="-9" width="10" height="18" rx="5"/>',
  bright:
    '<circle r="9" /><circle cx=".9" r="6.2" fill="#23446b"/><circle cx="-1" cy="-2" r="2.5"/><path d="M3 0 4 2 6 3 4 4 3 6 2 4 0 3 2 2Z"/>',
  spark: `<path d="${star}"/>`,
  grin: '<path d="M-7 3Q0 -10 7 3" stroke="#efffff" stroke-width="5.5" fill="none"/>',
  focus: '<path d="M-8 -6 8 -2C8 11 -8 10 -8 -6Z"/>',
  code: '<path d="M3 -7 -4 0 3 7" fill="none" stroke="#d1ffff" stroke-width="5"/>',
  heart: '<path d="M0 8Q-14 -2 -7 -7Q-4 -10 0 -5Q5 -10 8 -6Q13 -1 0 8Z"/>',
  lens: '<circle r="9" fill="#68f6ff"/><circle r="5.5" fill="#142855"/><circle r="2.6"/>',
  pixel:
    '<path d="M-6 -8H6V-5H8V6H5V8H-6V5H-8V-5H-6Z"/><path d="M0 2h5v4H0Z" fill="#61ceff"/>',
};

const cap = {
  orbit:
    '<g transform="rotate(-14 64 30)"><path d="M23 22C-3 53 120 44 104 24" fill="none" stroke="#bcfaff" stroke-width="4"/><circle cx="102" cy="26" r="7" fill="url(#gem)"/></g>',
  bolt: '<rect x="52" y="16" width="24" height="12" rx="6" fill="url(#shell)"/><circle cx="64" cy="21" r="4.5" fill="#b3faff"/><path fill="url(#ice)" d="M12 49 2 69H10L7 83 21 61H13L17 49Z M116 49 126 69H118L121 83 107 61H115L111 49Z"/>',
  shield:
    '<path d="M64 7 83 14V24Q82 38 64 45Q46 38 45 24V14Z" fill="url(#shell)" stroke="#fff" stroke-width="3"/><path d="m55 24 6 6 12 -12" fill="none" stroke="#fff" stroke-width="5"/>',
  halo: '<ellipse cx="64" cy="14" rx="20" ry="6.5" fill="#ffffffd9" stroke="url(#ice)" stroke-width="7"/>',
  git: '<g transform="rotate(-12 64 27)"><rect x="48" y="11" width="32" height="32" rx="8" fill="#ff7445" stroke="#fff3e6" stroke-width="2.4"/><path d="M58 17V35M58 31Q70 31 70 21" fill="none" stroke="white" stroke-width="3.8"/><circle cx="58" cy="18" r="3.5"/><circle cx="58" cy="35" r="3.5"/><circle cx="70" cy="20" r="3.5"/></g>',
  flow: '<path d="M64 17V26M49 34V26H79V34" fill="none" stroke="#193d8a" stroke-width="4.2"/><g stroke="white" stroke-width="2"><rect x="54" y="7" width="20" height="14" rx="4" fill="url(#shell)"/><rect x="41" y="30" width="16" height="12" rx="3" fill="#14cabb"/><rect x="71" y="30" width="16" height="12" rx="3" fill="#7471fc"/></g>',
  docs: '<g transform="rotate(10 65 25)"><rect x="48" y="12" width="24" height="30" rx="4" fill="#5548b7" transform="rotate(-24 60 27)"/><path d="M54 9H71L80 18V39H54Z" fill="#fff" stroke="#8572ef" stroke-width="1.8"/><path d="M70 9V19H80" fill="#aaa7ff"/><path d="M60 25H74M60 31H69" stroke="#6555e9" stroke-width="3.3"/></g>',
  api: '<path d="M51 11H48Q44 11 44 18Q44 25 39 25Q44 25 44 32Q44 39 51 39 M77 11H80Q84 11 84 18Q84 25 89 25Q84 25 84 32Q84 39 77 39" fill="none" stroke="#273f84" stroke-width="5.3"/><path d="M67 15 61 34" stroke="#137890" stroke-width="5"/>',
  wrench:
    '<g transform="rotate(44 64 24)"><path d="M58 9A11 11 0 0 0 59 28V42Q64 48 69 42V28A11 11 0 0 0 70 9V19L64 23 58 19Z" fill="url(#metal)" stroke="#375d99" stroke-width="2.4"/><circle cx="64" cy="39" r="2" fill="#425e8c"/></g>',
  hardhat:
    '<path d="M29 37Q32 13 64 13Q96 13 99 37Z" fill="url(#gold)"/><rect x="57" y="9" width="14" height="27" rx="5" fill="#ffd44a"/><path d="M23 38Q64 33 105 38" fill="none" stroke="#d96a13" stroke-width="10"/><path d="M23 36Q64 31 105 36" fill="none" stroke="#ffe074" stroke-width="6"/>',
  nodes:
    '<path d="M46 31 64 12 82 31Z" fill="none" stroke="#4256bd" stroke-width="5"/><g stroke="#f2fcff" stroke-width="2.3"><circle cx="64" cy="13" r="8" fill="#438fff"/><circle cx="46" cy="32" r="8" fill="#29c9bc"/><circle cx="82" cy="32" r="8" fill="#9465fb"/></g>',
  pencil:
    '<g transform="rotate(-43 64 26)"><path d="M42 26 51 19H82V33H51Z" fill="url(#gold)" stroke="#fff6e4" stroke-width="2"/><path d="M41 26 52 19V33Z" fill="#fff3d2"/><path d="M42 26 47 23V29Z" fill="#30426a"/><rect x="76" y="19" width="9" height="14" rx="3" fill="#ff7269"/></g>',
  education:
    '<path d="M43 23V36Q64 47 85 36V23" fill="#394595"/><path d="M31 22 64 8 97 22 64 33Z" fill="#5264db" stroke="white" stroke-width="2"/><path d="M89 26V40" stroke="#ffb936" stroke-width="4"/>',
  cloud:
    '<path d="M50 38A10 10 0 1 1 51 18A14 14 0 0 1 77 20A9 9 0 1 1 79 38Z" fill="url(#metal)" stroke="#81caff" stroke-width="2"/>',
  cross:
    '<rect x="45" y="12" width="38" height="29" rx="9" fill="#fff"/><path d="M64 18V35M56 26H72" stroke="#fa5579" stroke-width="7"/>',
  bars: '<path d="M51 35V27M64 35V20M77 35V12" fill="none" stroke="#273f85" stroke-width="10"/><path d="M51 33V26M64 33V19M77 33V11" fill="none" stroke="#9bfcff" stroke-width="7"/>',
  buds: '<path d="M64 35Q43 33 44 12Q64 12 64 35" fill="#86db3e"/><path d="M63 32Q62 9 86 10Q85 31 63 32" fill="#24be7c"/>',
  heart:
    '<path d="M64 40Q36 21 49 12Q57 7 64 17Q72 7 79 12Q91 21 64 40Z" fill="#ff5679" stroke="white" stroke-width="2.5"/>',
  trend:
    '<path d="M43 35 57 22 66 30 84 12M71 12H84V25" fill="none" stroke="#0d6885" stroke-width="8"/><path d="M43 34 57 21 66 29 84 11M71 11H84V24" fill="none" stroke="white" stroke-width="4.4"/>',
  video:
    '<rect x="43" y="12" width="42" height="29" rx="9" fill="#253171" stroke="white" stroke-width="2.5"/><path d="M60 18 74 26 60 35Z"/>',
  note: '<path d="M45 13H83V36H62L51 43V36H45Z" fill="white" stroke="#94c7de" stroke-width="2"/><circle cx="56" cy="25" r="3.2" fill="#3477ba"/><circle cx="65" cy="25" r="3.2" fill="#3477ba"/><circle cx="74" cy="25" r="3.2" fill="#3477ba"/>',
  book: '<path d="M64 40Q54 34 43 35V13Q56 12 64 19Q72 12 85 13V35Q74 34 64 40Z" stroke="#5377cd" stroke-width="2"/><path d="M64 19V39" stroke="#abc0fa" stroke-width="3"/>',
  bag: '<path d="M56 22V17A8 8 0 0 1 72 17V22" fill="none" stroke="#936118" stroke-width="4"/><path d="M48 20H80L83 41H45Z" fill="url(#gold)" stroke="white" stroke-width="2"/><path d="M58 28Q64 36 70 28" fill="none" stroke="#bf621f" stroke-width="3"/>',
  coin: '<circle cx="64" cy="25" r="17" stroke="#fffad2" stroke-width="2.5" fill="url(#gold)"/><path d="M56 17 64 26 72 17M57 28H71M64 26V36" stroke="#bd6a17" fill="none" stroke-width="4"/>',
  signal:
    '<circle cx="64" cy="36" r="4"/><path d="M53 28Q64 18 75 28M44 20Q64 2 84 20" fill="none" stroke="#df4353" stroke-width="5.5"/>',
  case: '<rect x="56" y="10" width="16" height="10" rx="3" fill="none" stroke="#364584" stroke-width="4"/><rect x="44" y="17" width="40" height="24" rx="5" fill="url(#metal)" stroke="#657baf" stroke-width="2"/><path d="M45 27H83M64 26V31" stroke="#657baf" stroke-width="3"/>',
  scale:
    '<path d="M64 12V38M45 18H83M56 39H72" stroke="#735337" stroke-width="4"/><path d="M46 19 38 34H54ZM82 19 74 34H90Z" fill="url(#gold)" stroke="#b7761a" stroke-width="2"/>',
  magic:
    '<path d="M51 38 72 17" stroke="#373574" stroke-width="7"/><path d="M65 24 73 16" stroke="#ecab2a" stroke-width="6"/><path d="M50 8Q51 18 60 19Q51 20 50 29Q48 20 40 19Q48 18 50 8M80 26Q81 33 88 34Q81 35 80 42Q79 35 72 34Q79 33 80 26" fill="#fff3a7"/>',
};

const designs = {
  default: ["ocean", "orbit", "spark"],
  "general-assistant": ["iris", "halo", "bright"],
  "expert-git": ["tangerine", "git", "code"],
  "expert-flowchart": ["sky", "flow", "spark"],
  "expert-docs": ["grape", "docs", "beam"],
  "expert-api": ["lagoon", "api", "code"],
  "expert-ops": ["mint", "wrench", "lens"],
  "expert-engineering": ["ocean", "hardhat", "focus"],
  "multi-agent-orchestrator": ["iris", "nodes", "spark"],
  "ai-safety-guardian": ["mint", "shield", "beam"],
  "ai-coding-coach": ["iris", "bolt", "focus"],
  "business-operations": ["steel", "case", "bright"],
  "clinical-learning-subscription": ["rose", "cross", "bright"],
  "cvm-ai-doctor": ["sky", "cloud", "lens"],
  "cvm-cluster-doctor": ["lagoon", "nodes", "pixel"],
  "karpathy-knowledge-base": ["grape", "book", "lens"],
  "meituan-living-assistant": ["mango", "bag", "grin"],
  "news-trend": ["coral", "trend", "pixel"],
  "office-automation": ["ocean", "bolt", "beam"],
  "parenting-companion": ["rose", "buds", "heart"],
  "stock-assistant": ["jade", "trend", "focus"],
  "superpowers-methodology": ["iris", "magic", "spark"],
  "tencentcloud-api": ["ocean", "cloud", "code"],
  "wechat-ops": ["jade", "note", "grin"],
  "scene-default": ["sky", "halo", "beam"],
  "scene-tech": ["steel", "api", "pixel"],
  "scene-office": ["iris", "case", "beam"],
  "scene-data": ["lagoon", "bars", "lens"],
  "scene-education": ["ocean", "education", "grin"],
  "scene-healthcare": ["mint", "cross", "heart"],
  "scene-marketing": ["coral", "signal", "spark"],
  "scene-content-creation": ["rose", "pencil", "grin"],
  "scene-design": ["grape", "magic", "heart"],
  "scene-media": ["coral", "video", "beam"],
  "scene-ecommerce": ["tangerine", "bag", "bright"],
  "scene-finance": ["mango", "coin", "lens"],
  "scene-hr": ["jade", "heart", "grin"],
  "scene-legal": ["steel", "scale", "beam"],
};

function portrait(id, [tone, headgear, eye], role = false) {
  const [ice, base, shade, paper] = palette[tone];
  const light = eye === "bright" ? "#edffff" : "#f7ffff";
  const side = (direction) => `<g transform="translate(${
    64 + direction * 44
  } 70) scale(${direction} 1)">
    <rect x="-2" y="-12" width="15" height="24" rx="7.5" fill="url(#ice)"/>
    <rect x="-6" y="-16" width="14" height="32" rx="7" fill="url(#shell)"/>
    <path d="M4 -10V-1" stroke="white" stroke-width="2.4" opacity=".4"/>
  </g>`;
  const iris = (direction) => `<g transform="translate(${
    64 + direction * 14
  } 68) scale(${-direction} 1)">
    <circle r="14" fill="url(#shine)" opacity=".48"/>${eyes[eye]}
  </g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" role="img" aria-label="${id}" fill="${light}" stroke-linecap="round" stroke-linejoin="round">
  <!-- Generated by scripts/generate-expert-avatars.mjs -->
  <defs>
    <linearGradient id="bg" x2=".45" y2="1"><stop stop-color="#f9fcff"/><stop offset="1" stop-color="${paper}"/></linearGradient>
    <linearGradient id="ice" x2=".28" y2="1"><stop stop-color="${ice}"/><stop offset=".48" stop-color="${base}"/><stop offset="1" stop-color="${shade}"/></linearGradient>
    <radialGradient id="shell" cx=".3" cy=".06" r=".99"><stop stop-color="#fcffff"/><stop offset=".2" stop-color="${ice}"/><stop offset=".64" stop-color="${base}"/><stop offset="1" stop-color="${shade}"/></radialGradient>
    <linearGradient id="glass" x2=".23" y2="1"><stop stop-color="#253259"/><stop offset=".5" stop-color="#0b1736"/><stop offset="1" stop-color="#273963"/></linearGradient>
    <radialGradient id="shine"><stop stop-color="#83efff"/><stop offset="1" stop-color="#69eaff" stop-opacity="0"/></radialGradient>
    <radialGradient id="shade"><stop stop-color="${shade}" stop-opacity=".42"/><stop offset="1" stop-color="${base}" stop-opacity="0"/></radialGradient>
    ${
      headgear === "orbit"
        ? '<radialGradient id="gem" cx=".35" cy=".24" r=".8"><stop stop-color="white"/><stop offset=".55" stop-color="#58e1ff"/><stop offset="1" stop-color="#328cfb"/></radialGradient>'
        : ""
    }
    ${
      cap[headgear].includes("#metal")
        ? '<linearGradient id="metal" x2="0.32" y2="1"><stop stop-color="white"/><stop offset=".53" stop-color="#ecf8ff"/><stop offset="1" stop-color="#91bcff"/></linearGradient>'
        : ""
    }
    ${
      cap[headgear].includes("#gold")
        ? '<linearGradient id="gold" x2="0.2" y2="1"><stop stop-color="#fff9b1"/><stop offset=".46" stop-color="#ffcb43"/><stop offset="1" stop-color="#f28a24"/></linearGradient>'
        : ""
    }
  </defs>
  <rect width="128" height="128" rx="${role ? 64 : 32}" fill="url(#bg)"/>
  <ellipse cx="64" cy="107" rx="44" ry="12" fill="url(#shade)"/>
  ${side(-1)}${side(1)}
  <path d="M19 69Q19 28 55 27H73Q109 28 109 69Q109 108 74 108H54Q19 108 19 69Z" fill="url(#shell)" stroke="${shade}" stroke-opacity=".18"/>
  <path d="M27 54Q32 34 56 32Q37 36 30 55Z" opacity=".64"/>
  <path d="M34 94Q63 110 95 93Q84 106 64 104Q44 106 34 94" fill="${ice}" opacity=".2"/>
  <rect x="29" y="46" width="70" height="46" rx="21" fill="url(#glass)" stroke="${ice}" stroke-width="2.3"/>
  <path d="M34 65Q35 49 54 50Q44 55 41 65" opacity=".18"/>
  <g fill="${ice}" opacity=".48"><ellipse cx="40" cy="79" rx="4.7" ry="2.6"/><ellipse cx="88" cy="79" rx="4.7" ry="2.6"/></g>
  ${iris(-1)}${iris(1)}
  ${cap[headgear]}
</svg>\n`.replace(/^ +\n/gm, "");
}

function save(folder, id, design, role = false) {
  writeFileSync(
    new URL(`../public/${folder}/${id}.svg`, import.meta.url),
    portrait(id, design, role),
  );
}
for (const [id, design] of Object.entries(designs))
  save("experts/avatars", id, design);
save("assets/svg", "avatar-ai-planner", ["sky", "orbit", "spark"], true);
save("assets/svg", "avatar-ai-executor", designs["ai-coding-coach"], true);
save("assets/svg", "avatar-ai-checker", designs["ai-safety-guardian"], true);
save("assets/svg", "avatar-ai-assistant", designs["general-assistant"], true);
