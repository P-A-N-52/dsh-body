/**
 * 终端输出文本安全与显示宽度（纯函数，宿主无关）。
 *
 * - stripControlSequences：剥离 ESC/CSI/OSC/C0-C1 控制序列——配置文本、存档快照值、
 *   标签字典与用户输入写入终端前一律先过滤，任何字段不产生终端控制注入（§三④渲染安全）。
 * - displayWidth：显示宽度按码元计，CJK 统一表意文字、全角形式与 emoji 宽字符计 2，
 *   其余计 1（宽字符按大宽度计，宁多勿少——多计只会截短不会溢出）。
 * - truncateToWidth：按显示宽度截断，不切半宽字符，结果宽度恒 ≤ width。
 *
 * 依据：wcwidth 大宽度区间表（East Asian Wide/Fullwidth + emoji 呈现区）；
 * 无逐版 Unicode 全表（design 取舍：终端宽度本身是近似量，超宽方向保守不溢出）。
 */

// 剥离顺序敏感：7 位与 8 位字符串序列（OSC/DCS/SOS/PM/APC，吞到终止符或行尾）、
// CSI（含 8 位 \x9b，连同参数字节）、其余 ESC 序列，最后裸 C0/C1 控制字符。
// eslint-disable-next-line no-control-regex
const CONTROL_PATTERN = /(?:\x1b|\x9d)[PX^_].*?(?:\x1b\\|\x9c|\x07|$)|\x1b\][^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)|\x9d[^\x07\x1b\x9c]*(?:\x07|\x1b\\|\x9c|$)|\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|\x9b[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|\x1b[\x20-\x2f]*[\x30-\x7e]|[\x00-\x1f\x7f-\x9f]/g;

/**
 * 剥离终端控制序列：CSI、OSC（BEL/ST/行尾终止）、其余 ESC 序列、8 位 C1 序列与裸控制字符。
 * @param {string} text 任意来源文本（配置、存档值、标签、用户输入）
 * @returns {string} 可安全写入终端的纯文本
 */
export function stripControlSequences(text) {
  return String(text).replace(CONTROL_PATTERN, '');
}

// 宽字符区间（占用 2 列）：CJK 部首/表意文字、全角形式、谚文音节、emoji 呈现区。
// 取大宽度口径：歧义区（如 ⌚）按 2 计，保证截断不溢出。
const WIDE_RANGES = [
  [0x1100, 0x115f],   // 谚文字母
  [0x231a, 0x231b],   // ⌚ ⌛
  [0x23e9, 0x23ec],
  [0x23f0, 0x23f0],
  [0x23f3, 0x23f3],
  [0x25fd, 0x25fe],
  [0x2614, 0x2615],
  [0x2648, 0x2653],
  [0x267f, 0x267f],
  [0x2693, 0x2693],
  [0x26a1, 0x26a1],
  [0x26aa, 0x26ab],
  [0x26bd, 0x26be],
  [0x26c4, 0x26c5],
  [0x26ce, 0x26ce],
  [0x26d4, 0x26d4],
  [0x26ea, 0x26ea],
  [0x26f2, 0x26f3],
  [0x26f5, 0x26f5],
  [0x26fa, 0x26fa],
  [0x26fd, 0x26fd],
  [0x2705, 0x2705],
  [0x270a, 0x270b],
  [0x2728, 0x2728],
  [0x274c, 0x274c],
  [0x274e, 0x274e],
  [0x2753, 0x2755],
  [0x2757, 0x2757],
  [0x2795, 0x2797],
  [0x27b0, 0x27b0],
  [0x27bf, 0x27bf],
  [0x2b1b, 0x2b1c],
  [0x2b50, 0x2b50],
  [0x2b55, 0x2b55],
  [0x2e80, 0x2e99],   // CJK 部首补充
  [0x2e9b, 0x2ef3],
  [0x2f00, 0x2fd5],   // 康熙部首
  [0x2ff0, 0x2ffb],
  [0x3000, 0x3029],   // CJK 符号和标点（含全角空格）
  [0x302e, 0x303e],
  [0x3041, 0x3096],   // 平假名
  [0x3099, 0x30ff],   // 片假名
  [0x3105, 0x312d],   // 注音
  [0x3131, 0x318e],   // 谚文兼容字母
  [0x3190, 0x31ba],
  [0x31c0, 0x31e3],
  [0x31f0, 0x321e],
  [0x3220, 0x3247],
  [0x3250, 0x32fe],
  [0x3300, 0x4dbf],   // 方形/CJK 兼容、扩展 A
  [0x4e00, 0xa48c],   // CJK 统一表意文字
  [0xa490, 0xa4c6],
  [0xa960, 0xa97c],
  [0xac00, 0xd7a3],   // 谚文音节
  [0xf900, 0xfaff],   // CJK 兼容表意文字
  [0xfe10, 0xfe19],
  [0xfe30, 0xfe52],
  [0xfe54, 0xfe66],
  [0xfe68, 0xfe6b],
  [0xff00, 0xff60],   // 全角形式
  [0xffe0, 0xffe6],
  [0x16fe0, 0x16fe0],
  [0x17000, 0x187ec],
  [0x18800, 0x18af2],
  [0x1b000, 0x1b001],
  [0x1f004, 0x1f004],
  [0x1f0cf, 0x1f0cf],
  [0x1f18e, 0x1f18e],
  [0x1f191, 0x1f19a],
  [0x1f200, 0x1f202],
  [0x1f210, 0x1f23b],
  [0x1f240, 0x1f248],
  [0x1f250, 0x1f251],
  [0x1f300, 0x1f320], // emoji 呈现区
  [0x1f32d, 0x1f335],
  [0x1f337, 0x1f37c],
  [0x1f37e, 0x1f393],
  [0x1f3a0, 0x1f3ca],
  [0x1f3cf, 0x1f3d3],
  [0x1f3e0, 0x1f3f0],
  [0x1f3f4, 0x1f3f4],
  [0x1f3f8, 0x1f43e],
  [0x1f440, 0x1f440],
  [0x1f442, 0x1f4fc],
  [0x1f4ff, 0x1f53d],
  [0x1f54b, 0x1f54e],
  [0x1f550, 0x1f567],
  [0x1f57a, 0x1f57a],
  [0x1f595, 0x1f596],
  [0x1f5a4, 0x1f5a4],
  [0x1f5fb, 0x1f64f],
  [0x1f680, 0x1f6c5],
  [0x1f6cc, 0x1f6cc],
  [0x1f6d0, 0x1f6d2],
  [0x1f6eb, 0x1f6ec],
  [0x1f6f4, 0x1f6f6],
  [0x1f910, 0x1f91e],
  [0x1f920, 0x1f927],
  [0x1f930, 0x1f930],
  [0x1f933, 0x1f93e],
  [0x1f940, 0x1f94b],
  [0x1f950, 0x1f95e],
  [0x1f980, 0x1f991],
  [0x1f9c0, 0x1f9c0],
  [0x20000, 0x2fffd], // CJK 扩展 B+
  [0x30000, 0x3fffd],
];

/**
 * 终端显示宽度：宽字符计 2、其余计 1，按 Unicode 码元迭代（代理对不拆）。
 * 输入应已剥离控制序列；残留控制字符按 1 计入（宁多勿少）。
 * @param {string} text
 * @returns {number} 列宽
 */
export function displayWidth(text) {
  let width = 0;
  for (const ch of String(text)) {
    const code = ch.codePointAt(0);
    let wide = false;
    if (code >= 0x1100) {
      for (const [lo, hi] of WIDE_RANGES) {
        if (code >= lo && code <= hi) {
          wide = true;
          break;
        }
      }
    }
    width += wide ? 2 : 1;
  }
  return width;
}

/**
 * 按显示宽度截断：不切半宽字符，结果宽度恒 ≤ width。
 * @param {string} text
 * @param {number} width 可用列宽；≤ 0 或非有限数按空串处理
 * @returns {string}
 */
export function truncateToWidth(text, width) {
  if (!(width > 0)) {
    return '';
  }
  let out = '';
  let used = 0;
  for (const ch of String(text)) {
    const w = displayWidth(ch);
    if (used + w > width) {
      break;
    }
    out += ch;
    used += w;
  }
  return out;
}

/**
 * 按显示宽度右填充空格至 width（截断优先，绝不超宽）。
 * 供表格等需要对齐的渲染器内部使用。
 * @param {string} text
 * @param {number} width
 * @returns {string} 宽度恰为 width 的文本（width ≤ 0 时空串）
 */
export function padToWidth(text, width) {
  const truncated = truncateToWidth(text, width);
  const gap = width - displayWidth(truncated);
  return gap > 0 ? truncated + ' '.repeat(gap) : truncated;
}
