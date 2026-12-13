/**
 * 终端层：raw 模式、键输入字节解析与帧输出（宿主无关）。
 *
 * createTerminal({ input, output, escTimeoutMs? }) →
 *   { enterRaw(), restore(), onInput(cb), writeFrame(lines), columns(), rows(), flush() }
 *
 * - enterRaw 在 TTY 输入上 setRawMode(true)，只进入一次；restore() 幂等恢复并停止监听。
 * - 输入字节解析：CSI/SS3 方向键与 Home/End/Delete/Backtab、回车（CR/LF）、0x03 → ctrl-c
 *   （raw 下不产生 SIGINT）、0x13 → ctrl-s、0x04 或流 end → eof、0x7f/0x08 → backspace、
 *   0x09 → tab。方向键序列可能被终端分片送达：未完成的转义序列跨 chunk 缓冲；
 *   裸 ESC 无法与序列前缀区分，等待 escTimeoutMs（默认 25ms）后按 escape 键上报。
 * - 可打印字符（含中文等多字节 UTF-8）按 Unicode 码元上报 { key: 'char', char }，
 *   分片 UTF-8 跨 chunk 重组；非法字节按 U+FFFD 替换，不吞输入。
 * - writeFrame(lines) 写帧：内容行先整体过 stripControlSequences（快照值/配置/用户输入
 *   不可注入终端控制序列），宽度超限行截断；终端自身的帧管理序列（清屏）另行发出。
 * - flush() 返回 Promise，等待已排队写出的回调全部落地；restore 后也允许 flush 收尾。
 */

import { stripControlSequences, truncateToWidth } from './text-safe.js';

const KEY_FINAL_BYTES = {
  A: 'up',
  B: 'down',
  C: 'right',
  D: 'left',
  H: 'home',
  F: 'end',
  Z: 'backtab',
};

const CSI_TILDE_KEYS = {
  1: 'home',
  3: 'delete',
  4: 'end',
  7: 'home',
  8: 'end',
};

function isPrintableCodePoint(code) {
  return code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f);
}

export function createTerminal({ input, output, escTimeoutMs = 25 } = {}) {
  if (!input || !output) {
    throw new TypeError('createTerminal: input 与 output 都是必需的');
  }
  const callbacks = [];
  let rawActive = false;
  let restored = false;
  let pending = Buffer.alloc(0);
  let escTimer = null;
  let utf8Need = 0;
  let utf8Bytes = [];
  const pendingWrites = new Set();

  function emit(key) {
    for (const cb of callbacks) cb(key);
  }

  function cancelEscTimer() {
    if (escTimer !== null) {
      clearTimeout(escTimer);
      escTimer = null;
    }
  }

  function scheduleEscTimer() {
    cancelEscTimer();
    escTimer = setTimeout(() => {
      escTimer = null;
      if (pending.length === 1 && pending[0] === 0x1b) {
        pending = Buffer.alloc(0);
        emit({ key: 'escape' });
      }
    }, escTimeoutMs);
    if (typeof escTimer.unref === 'function') escTimer.unref();
  }

  function feedByte(byte) {
    // 控制字节优先：Ctrl+C/Ctrl+S/Ctrl+D/回车/退格/Tab。
    if (byte === 0x03) { emit({ key: 'ctrl-c' }); return; }
    if (byte === 0x13) { emit({ key: 'ctrl-s' }); return; }
    if (byte === 0x04) { emit({ key: 'eof' }); return; }
    if (byte === 0x0d || byte === 0x0a) { emit({ key: 'enter' }); return; }
    if (byte === 0x7f || byte === 0x08) { emit({ key: 'backspace' }); return; }
    if (byte === 0x09) { emit({ key: 'tab' }); return; }
    if (byte < 0x20 || byte === 0x7f) return; // 其余 C0 控制字节忽略
    feedPrintableByte(byte);
  }

  function feedPrintableByte(byte) {
    if (utf8Need > 0) {
      if ((byte & 0xc0) === 0x80) {
        utf8Bytes.push(byte);
        utf8Need -= 1;
        if (utf8Need === 0) {
          emit({ key: 'char', char: Buffer.from(utf8Bytes).toString('utf8') });
          utf8Bytes = [];
        }
        return;
      }
      // 非法续字节：此前半成品按替换符吐出，当前字节重新走判定。
      emit({ key: 'char', char: '�' });
      utf8Need = 0;
      utf8Bytes = [];
    }
    if (byte < 0x80) {
      if (isPrintableCodePoint(byte)) emit({ key: 'char', char: String.fromCharCode(byte) });
      return;
    }
    let need = 0;
    if ((byte & 0xe0) === 0xc0) need = 1;
    else if ((byte & 0xf0) === 0xe0) need = 2;
    else if ((byte & 0xf8) === 0xf0) need = 3;
    else {
      emit({ key: 'char', char: '�' });
      return;
    }
    utf8Bytes = [byte];
    utf8Need = need;
  }

  function mapCsiSequence(body, finalByte) {
    if (Object.hasOwn(KEY_FINAL_BYTES, finalByte)) {
      return KEY_FINAL_BYTES[finalByte];
    }
    if (finalByte === '~') {
      const head = body.split(';')[0];
      if (Object.hasOwn(CSI_TILDE_KEYS, head)) {
        return CSI_TILDE_KEYS[head];
      }
    }
    return null;
  }

  // 消费缓冲：返回是否还有未决内容（需要等待更多字节或定时器）。
  function drain() {
    for (;;) {
      if (pending.length === 0) return false;
      const first = pending[0];
      if (first !== 0x1b) {
        pending = pending.subarray(1);
        feedByte(first);
        continue;
      }
      // ESC 起首：可能是转义序列或裸 Esc。
      if (pending.length === 1) {
        scheduleEscTimer();
        return true;
      }
      const second = pending[1];
      if (second !== 0x5b && second !== 0x4f) {
        // 非 CSI/SS3 前缀：按裸 Esc 上报，后续字节重新解释。
        cancelEscTimer();
        pending = pending.subarray(1);
        emit({ key: 'escape' });
        continue;
      }
      const isCsi = second === 0x5b;
      let finalIndex = -1;
      let badIndex = -1;
      for (let i = 2; i < pending.length; i += 1) {
        const byte = pending[i];
        if (byte >= 0x40 && byte <= 0x7e) { finalIndex = i; break; }
        // CSI/SS3 参数与中间字节之外的字符为畸形序列（如嵌入了新的 ESC 或控制字节）。
        if (byte < 0x20 || byte > 0x3f) { badIndex = i; break; }
      }
      if (finalIndex === -1 && badIndex === -1) {
        return true; // 序列未收满，等待后续分片。
      }
      cancelEscTimer();
      if (badIndex !== -1) {
        // 丢弃畸形前缀但保留越界字节本身重新解释（控制字节与新序列都不吞）。
        pending = pending.subarray(badIndex);
        continue;
      }
      const body = pending.subarray(2, finalIndex).toString('ascii');
      const finalChar = String.fromCharCode(pending[finalIndex]);
      pending = pending.subarray(finalIndex + 1);
      if (isCsi) {
        const mapped = mapCsiSequence(body, finalChar);
        if (mapped !== null) emit({ key: mapped });
      } else if (Object.hasOwn(KEY_FINAL_BYTES, finalChar)) {
        emit({ key: KEY_FINAL_BYTES[finalChar] });
      }
      // 未知序列不产生按键。
    }
  }

  function onData(chunk) {
    if (restored) return;
    pending = pending.length === 0 ? Buffer.from(chunk) : Buffer.concat([pending, Buffer.from(chunk)]);
    drain();
  }

  function onEnd() {
    if (restored) return;
    cancelEscTimer();
    pending = Buffer.alloc(0);
    emit({ key: 'eof' });
  }

  input.on('data', onData);
  input.on('end', onEnd);

  function columnsOf() {
    const value = output.columns;
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 80;
  }

  return {
    enterRaw() {
      if (restored || rawActive) return;
      if (input.isTTY && typeof input.setRawMode === 'function') {
        input.setRawMode(true);
        rawActive = true;
      }
    },
    restore() {
      if (restored) return;
      restored = true;
      cancelEscTimer();
      if (rawActive && typeof input.setRawMode === 'function') {
        input.setRawMode(false);
      }
      rawActive = false;
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
    },
    onInput(cb) {
      callbacks.push(cb);
    },
    writeFrame(lines) {
      const width = columnsOf();
      const safe = lines.map((line) => truncateToWidth(stripControlSequences(String(line)), width));
      // 清屏归位是终端自身的帧管理序列，不属于内容；内容已全部剥离控制序列。
      const payload = `\x1b[H\x1b[2J${safe.join('\r\n')}`;
      const tracking = {};
      const promise = new Promise((resolve) => {
        tracking.resolve = resolve;
      });
      pendingWrites.add(promise);
      output.write(payload, () => {
        pendingWrites.delete(promise);
        tracking.resolve();
      });
    },
    columns: columnsOf,
    rows() {
      const value = output.rows;
      return Number.isFinite(value) && value > 0 ? Math.floor(value) : 24;
    },
    flush() {
      if (pendingWrites.size === 0) return Promise.resolve();
      return Promise.all([...pendingWrites]).then(() => undefined);
    },
  };
}
