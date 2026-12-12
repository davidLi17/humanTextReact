/**
 * Browser control tool definitions & CDP execution layer.
 * Inherits proven interaction mechanics from Kimi Browser Extension v2.0.41:
 * - Trusted CDP mouse/keyboard events with ShadowDOM-aware occlusion checks
 * - Type-matched native value setter for React/Vue inputs + contenteditable support
 * - Compressed JPEG viewport/element screenshot for multimodal vision models
 * - Robust navigation load waiter and full Chrome tab/tabGroup management
 */

import type { PlanStep } from '../../shared/types';
import {
  attachTab,
  handleJavaScriptDialog,
  isTabAttached,
  sendCDP,
  withTabLock,
} from './debugger';
import {
  callFunctionOnElement,
  clearTabRefs,
  releaseObject,
  resolveTargetObjectId,
} from './refs';
import {
  captureSnapshot,
  findElementsInAXTree,
  readReadablePage,
} from './snapshot';
import { setActiveTabVisual, showActionVisual } from './visuals';

export interface OpenAIToolDef {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ToolExecutionContext {
  tabId: number | null;
  setTabId: (tabId: number | null, created?: boolean) => void;
  background?: boolean;
  lockedTabId?: number;
  currentPlan?: PlanStep[];
  onPlanUpdate: (steps: PlanStep[]) => void;
  onFinish: (outcome: {
    status: 'success' | 'partial' | 'failed';
    summary: string;
    details?: string;
  }) => void;
  signal: AbortSignal;
}

export interface ToolExecutionResult {
  /** JSON-serializable payload sent back to LLM as tool message */
  output: Record<string, unknown>;
  /** Short human-readable summary shown in Side Panel timeline */
  summary: string;
  /** Optional JPEG data URL to attach as multimodal vision image & thumbnail */
  screenshotDataUrl?: string;
  /** Marks that page state likely changed (used by Auto-Vision mode) */
  mutatedPage?: boolean;
  /** True when finish_task was called */
  isTerminal?: boolean;
}

export const BROWSER_TOOLS: OpenAIToolDef[] = [
  {
    type: 'function',
    function: {
      name: 'update_plan',
      description:
        '声明或更新任务执行计划，让用户清楚知道你准备做什么、正在执行哪一步以及每一步的完成情况。在多步骤任务开始前和关键节点务必调用。',
      parameters: {
        type: 'object',
        properties: {
          steps: {
            type: 'array',
            description: '按执行顺序排列的步骤列表（通常 2-8 步）',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: '步骤唯一编号，如 "1", "2"' },
                title: { type: 'string', description: '简洁明了的中文步骤说明' },
                status: {
                  type: 'string',
                  enum: ['pending', 'in_progress', 'completed', 'failed'],
                },
                note: { type: 'string', description: '可选的简短进度备注' },
              },
              required: ['id', 'title', 'status'],
            },
          },
        },
        required: ['steps'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'snapshot',
      description:
        '读取当前标签页的无障碍结构树（ARIA Snapshot），为所有可交互元素分配稳定编号（如 @e1, @e2），同时返回页面 URL、标题和滚动进度。操作页面前通常应先调用此工具。',
      parameters: {
        type: 'object',
        properties: {
          filter: {
            type: 'string',
            enum: ['all', 'interactive'],
            description: '"all" 返回含文字与交互元素的完整结构；"interactive" 仅返回可交互元素以节省长度。默认 "all"。',
          },
          max_chars: {
            type: 'number',
            description: '最大返回字符数，默认 16000。',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_page',
      description: '提取当前网页的主要可读正文文本与标题层级，适合阅读文章、总结页面内容或提取大段文本。',
      parameters: {
        type: 'object',
        properties: {
          max_chars: {
            type: 'number',
            description: '最大提取字符数，默认 14000。',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'find_elements',
      description: '按关键词在当前页面的无障碍树中搜索匹配的元素并返回其 @eN 引用，适合在超长页面上快速定位按钮、链接或输入框。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '要查找的文本关键词（不区分大小写）' },
          limit: { type: 'number', description: '最多返回条数，默认 20' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'screenshot',
      description:
        '对当前浏览器视口（或指定元素）截图并以图片形式返回，帮助你从视觉上理解页面布局、图表、弹窗、卡片位置或验证页面渲染结果。',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: '可选：指定截取某个元素的 @eN 引用或 CSS 选择器；留空则截取当前整个可视窗口。',
          },
          quality: {
            type: 'number',
            description: 'JPEG 压缩质量（30-90），默认 68。',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'click',
      description:
        '点击页面元素。使用真实浏览器鼠标事件（CDP Input.dispatchMouseEvent），并会在网页上高亮显示点击位置。优先使用 snapshot 返回的 @eN 引用。',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: '目标元素引用（如 "@e12"）或 CSS 选择器',
          },
          double_click: {
            type: 'boolean',
            description: '是否双击，默认 false',
          },
        },
        required: ['target'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'fill',
      description:
        '清空并填写表单输入框、多行文本框或 contenteditable 富文本区域，自动触发 React/Vue 兼容的 input 与 change 事件。可选择填写后直接回车提交。',
      parameters: {
        type: 'object',
        properties: {
          target: {
            type: 'string',
            description: '输入框引用（如 "@e5"）或 CSS 选择器',
          },
          value: {
            type: 'string',
            description: '要填入的文本内容',
          },
          submit: {
            type: 'boolean',
            description: '填写完成后是否自动按下 Enter 键提交，默认 false',
          },
        },
        required: ['target', 'value'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'type_text',
      description: '通过浏览器底层输入法接口（CDP Input.insertText）在当前焦点处键入文本，适用于富文本编辑器、代码编辑器或 fill 无法写入的自定义控件。',
      parameters: {
        type: 'object',
        properties: {
          text: { type: 'string', description: '要键入的文本' },
        },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'press_key',
      description: '向当前页面发送真实键盘按键或快捷键组合（如 "Enter"、"Escape"、"Tab"、"ArrowDown"、"Mod+A"、"Backspace"）。',
      parameters: {
        type: 'object',
        properties: {
          keys: {
            type: 'string',
            description: '按键名称或组合键，多个按键用空格分隔，例如 "Enter" 或 "Mod+A Backspace"',
          },
          repeat: {
            type: 'number',
            description: '重复次数（1-20），默认 1',
          },
        },
        required: ['keys'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'select_option',
      description: '在原生 <select> 下拉框中按 value 或选项文本选择指定项。',
      parameters: {
        type: 'object',
        properties: {
          target: { type: 'string', description: '<select> 元素的 @eN 引用或 CSS 选择器' },
          value: { type: 'string', description: '要选中的 option value 或可见文本' },
        },
        required: ['target', 'value'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'scroll',
      description: '滚动当前页面：可按方向滚动（down/up/top/bottom），也可直接滚动到某个元素（target）或包含特定文字的位置（text）。',
      parameters: {
        type: 'object',
        properties: {
          direction: {
            type: 'string',
            enum: ['down', 'up', 'top', 'bottom'],
            description: '滚动方向，默认 down',
          },
          amount: {
            type: 'number',
            description: '滚动像素高度（direction 为 up/down 时生效），默认约为视口高度的 75%',
          },
          target: {
            type: 'string',
            description: '可选：滚动到指定 @eN 引用或 CSS 选择器元素使其居中可见',
          },
          text: {
            type: 'string',
            description: '可选：滚动到页面中包含指定文字的第一个可见元素',
          },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'navigate',
      description: '在当前标签页或新标签页中打开指定网址，并等待页面加载完成。如果当前在 chrome:// 等内置页，会自动新建标签页打开。',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '完整网址，例如 https://github.com' },
          new_tab: { type: 'boolean', description: '是否新建标签页打开，默认 false' },
        },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_tabs',
      description: '列出浏览器中所有打开的标签页（tabId、标题、URL、是否激活、分组 ID），用于跨标签页协作或整理标签页。',
      parameters: {
        type: 'object',
        properties: {},
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'manage_tab',
      description: '管理浏览器标签页：新建标签页、切换激活标签页、关闭标签页、刷新、后退/前进，或将多个标签页归入一个命名分组。',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['create', 'switch', 'close', 'reload', 'back', 'forward', 'group'],
            description: '要执行的标签页操作类型',
          },
          tab_id: {
            type: 'number',
            description: '目标标签页 ID（switch / close / reload / back / forward 使用；留空则作用于当前标签页）',
          },
          url: {
            type: 'string',
            description: '新建标签页时打开的 URL（action="create" 时可选）',
          },
          tab_ids: {
            type: 'array',
            items: { type: 'number' },
            description: 'action="group" 时要分组的标签页 ID 列表',
          },
          group_title: {
            type: 'string',
            description: 'action="group" 时的分组名称',
          },
          group_color: {
            type: 'string',
            enum: ['grey', 'blue', 'red', 'yellow', 'green', 'pink', 'purple', 'cyan', 'orange'],
            description: 'action="group" 时的分组颜色，默认 blue',
          },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'wait',
      description: '等待页面加载或动态内容出现：可等待固定毫秒数，或轮询等待指定文字/CSS选择器出现。',
      parameters: {
        type: 'object',
        properties: {
          ms: { type: 'number', description: '等待毫秒数（100-10000），默认 1000' },
          text: { type: 'string', description: '可选：等待页面中出现该文字（最长等待 10 秒）' },
          selector: { type: 'string', description: '可选：等待匹配该 CSS 选择器的元素出现（最长等待 10 秒）' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'handle_dialog',
      description: '处理当前页面阻塞的 JavaScript alert / confirm / prompt 弹窗。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['accept', 'dismiss'] },
          prompt_text: { type: 'string', description: '当弹窗为 prompt 时输入的文本' },
        },
        required: ['action'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'evaluate',
      description: '优先使用 read_page / snapshot；确需批量提取时执行 JavaScript 并返回 JSON（最多 8000 字符）。取文本用 String(el.textContent ?? "")，对缺失属性和 SVG 做检查，勿直接调用 innerText.replace。',
      parameters: {
        type: 'object',
        properties: {
          code: { type: 'string', description: '要执行的 JS 表达式（支持 await）' },
        },
        required: ['code'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'finish_task',
      description:
        '当任务已完成、部分完成或确认无法完成时调用此工具结束本轮执行，并向用户汇报明确的结果结论。',
      parameters: {
        type: 'object',
        properties: {
          status: {
            type: 'string',
            enum: ['success', 'partial', 'failed'],
            description: '最终执行结果状态',
          },
          summary: {
            type: 'string',
            description: '清晰、直接的最终结果总结（告知用户做了什么、查到了什么、是否成功）',
          },
          details: {
            type: 'string',
            description: '可选的详细补充数据或列表（支持 Markdown）',
          },
        },
        required: ['status', 'summary'],
      },
    },
  },
];

// --- Keyboard dispatch tables (aligned with Kimi v2.0.41) ---
const MODIFIERS: Record<string, { bit: number; key: string; code: string; vkc: number }> = {
  alt: { bit: 1, key: 'Alt', code: 'AltLeft', vkc: 18 },
  ctrl: { bit: 2, key: 'Control', code: 'ControlLeft', vkc: 17 },
  control: { bit: 2, key: 'Control', code: 'ControlLeft', vkc: 17 },
  cmd: { bit: 4, key: 'Meta', code: 'MetaLeft', vkc: 91 },
  meta: { bit: 4, key: 'Meta', code: 'MetaLeft', vkc: 91 },
  shift: { bit: 8, key: 'Shift', code: 'ShiftLeft', vkc: 16 },
};

const SPECIAL_KEYS: Record<string, { key: string; code: string; vkc: number; text?: string }> = {
  enter: { key: 'Enter', code: 'Enter', vkc: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', vkc: 13, text: '\r' },
  escape: { key: 'Escape', code: 'Escape', vkc: 27 },
  esc: { key: 'Escape', code: 'Escape', vkc: 27 },
  tab: { key: 'Tab', code: 'Tab', vkc: 9 },
  backspace: { key: 'Backspace', code: 'Backspace', vkc: 8 },
  delete: { key: 'Delete', code: 'Delete', vkc: 46 },
  space: { key: ' ', code: 'Space', vkc: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', vkc: 38 },
  up: { key: 'ArrowUp', code: 'ArrowUp', vkc: 38 },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', vkc: 40 },
  down: { key: 'ArrowDown', code: 'ArrowDown', vkc: 40 },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', vkc: 37 },
  left: { key: 'ArrowLeft', code: 'ArrowLeft', vkc: 37 },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', vkc: 39 },
  right: { key: 'ArrowRight', code: 'ArrowRight', vkc: 39 },
  home: { key: 'Home', code: 'Home', vkc: 36 },
  end: { key: 'End', code: 'End', vkc: 35 },
  pageup: { key: 'PageUp', code: 'PageUp', vkc: 33 },
  pagedown: { key: 'PageDown', code: 'PageDown', vkc: 34 },
};

let cachedOs: string | null = null;
async function getPlatformOs(): Promise<string> {
  if (!cachedOs) {
    cachedOs = (await browser.runtime.getPlatformInfo()).os;
  }
  return cachedOs;
}

function parseKeySpec(token: string) {
  const lower = token.toLowerCase();
  if (SPECIAL_KEYS[lower]) return SPECIAL_KEYS[lower];
  const fMatch = lower.match(/^f(\d{1,2})$/);
  if (fMatch) {
    const n = parseInt(fMatch[1], 10);
    if (n >= 1 && n <= 12) return { key: `F${n}`, code: `F${n}`, vkc: 111 + n };
  }
  if (token.length === 1) {
    if (/^[a-zA-Z]$/.test(token)) {
      const upper = token.toUpperCase();
      return { key: token.toLowerCase(), code: `Key${upper}`, vkc: upper.charCodeAt(0), text: token.toLowerCase() };
    }
    if (/^[0-9]$/.test(token)) {
      return { key: token, code: `Digit${token}`, vkc: token.charCodeAt(0), text: token };
    }
  }
  throw new Error(`press_key: 不支持的按键 "${token}"`);
}

async function dispatchKeysSequence(
  tabId: number,
  keysStr: string,
  repeat: number,
  signal?: AbortSignal,
): Promise<number> {
  const os = await getPlatformOs();
  const modDefault = os === 'mac' ? MODIFIERS.cmd : MODIFIERS.ctrl;
  const segments = keysStr
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (segments.length === 0) throw new Error('press_key: keys 不能为空');

  let dispatched = 0;
  for (let r = 0; r < repeat; r++) {
    for (const seg of segments) {
      const parts = seg
        .split('+')
        .map((p) => p.trim())
        .filter(Boolean);
      let modBits = 0;
      const mods: Array<{ bit: number; key: string; code: string; vkc: number }> = [];
      for (let i = 0; i < parts.length - 1; i++) {
        const key = parts[i].toLowerCase();
        const mod = key === 'mod' ? modDefault : MODIFIERS[key];
        if (!mod) throw new Error(`press_key: 未知修饰键 "${parts[i]}"`);
        modBits |= mod.bit;
        mods.push(mod);
      }
      const spec = parseKeySpec(parts[parts.length - 1]);
      const shifted = (modBits & MODIFIERS.shift.bit) !== 0;
      const keyChar = shifted && spec.key.length === 1 ? spec.key.toUpperCase() : spec.key;
      const textChar =
        (modBits & ~MODIFIERS.shift.bit) === 0 && spec.text !== undefined
          ? shifted && spec.text.length === 1
            ? spec.text.toUpperCase()
            : spec.text
          : undefined;

      let curMod = 0;
      for (const m of mods) {
        curMod |= m.bit;
        await sendCDP(tabId, 'Input.dispatchKeyEvent', {
          type: 'keyDown',
          modifiers: curMod,
          key: m.key,
          code: m.code,
          windowsVirtualKeyCode: m.vkc,
        }, { signal });
      }

      await sendCDP(tabId, 'Input.dispatchKeyEvent', {
        type: 'keyDown',
        modifiers: modBits,
        key: keyChar,
        code: spec.code,
        windowsVirtualKeyCode: spec.vkc,
        ...(textChar !== undefined ? { text: textChar } : {}),
      }, { signal });

      await sendCDP(tabId, 'Input.dispatchKeyEvent', {
        type: 'keyUp',
        modifiers: modBits,
        key: keyChar,
        code: spec.code,
        windowsVirtualKeyCode: spec.vkc,
      }, { signal });

      for (let i = mods.length - 1; i >= 0; i--) {
        const m = mods[i];
        curMod &= ~m.bit;
        await sendCDP(tabId, 'Input.dispatchKeyEvent', {
          type: 'keyUp',
          modifiers: curMod,
          key: m.key,
          code: m.code,
          windowsVirtualKeyCode: m.vkc,
        }, { signal });
      }
      dispatched++;
    }
  }
  return dispatched;
}

async function resolveActiveTabId(ctx: ToolExecutionContext): Promise<number> {
  if (ctx.tabId === null) throw new Error('目标标签页已关闭，请明确新建或切换标签页。');
  const tab = await browser.tabs.get(ctx.tabId);
  if (tab?.id !== ctx.tabId) throw new Error('目标标签页已失效。');
  return ctx.tabId;
}

function isRestrictedUrl(url?: string): boolean {
  if (!url) return true;
  return (
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('devtools://')
  );
}

export async function waitForTabLoad(tabId: number, signal?: AbortSignal, timeoutMs = 20_000): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(poller);
      browser.tabs.onUpdated.removeListener(onUpdated);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve();
    };

    const onAbort = () => finish(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    signal?.addEventListener('abort', onAbort, { once: true });

    const onUpdated = (id: number, info: Browser.tabs.OnUpdatedInfo, tab: Browser.tabs.Tab) => {
      if (id === tabId && info.status === 'complete' && tab.url && tab.url !== 'about:blank') {
        finish();
      }
    };
    browser.tabs.onUpdated.addListener(onUpdated);

    const timer = setTimeout(() => finish(), timeoutMs);

    const poller = setInterval(async () => {
      try {
        const t = await browser.tabs.get(tabId);
        if (t.status === 'complete' && t.url && t.url !== 'about:blank') {
          finish();
        }
      } catch {
        finish();
      }
    }, 600);

    browser.tabs.get(tabId).then((t) => {
      if (t.status === 'complete' && t.url && t.url !== 'about:blank') {
        finish();
      }
    }).catch(() => finish());
  });
}

async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    if (signal?.aborted) {
      onAbort();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function captureViewportScreenshot(
  tabId: number,
  options?: { target?: string; quality?: number; signal?: AbortSignal },
): Promise<{ dataUrl: string; byteLength: number }> {
  const tab = await browser.tabs.get(tabId);
  if (isRestrictedUrl(tab.url)) throw new Error('当前是浏览器内置页，不能截图；请直接向用户说明，不要反复尝试。');
  const quality = Math.min(Math.max(Number(options?.quality ?? 68), 30), 92);
  await attachTab(tabId, options?.signal);

  const params: Record<string, unknown> = {
    format: 'jpeg',
    quality,
  };

  if (options?.target) {
    const { objectId } = await resolveTargetObjectId(tabId, options.target, 'screenshot', options.signal);
    try {
      await callFunctionOnElement(
        tabId,
        objectId,
        "function() { this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); }",
        'screenshot',
        undefined,
        options.signal,
      );
      const box = await sendCDP<{ model?: { border?: number[] } }>(
        tabId,
        'DOM.getBoxModel',
        { objectId },
        { signal: options.signal },
      );
      const b = box.model?.border;
      if (b && b.length >= 8) {
        const xs = [b[0], b[2], b[4], b[6]];
        const ys = [b[1], b[3], b[5], b[7]];
        const x = Math.max(0, Math.min(...xs));
        const y = Math.max(0, Math.min(...ys));
        const width = Math.max(...xs) - x;
        const height = Math.max(...ys) - y;
        if (width > 0 && height > 0) {
          params.clip = { x, y, width, height, scale: 1 };
        }
      }
    } finally {
      await releaseObject(tabId, objectId);
    }
  }

  if (isTabAttached(tabId)) await setActiveTabVisual(tabId, false);
  const res = await sendCDP<{ data: string }>(tabId, 'Page.captureScreenshot', params, {
    signal: options?.signal,
  });
  return {
    dataUrl: `data:image/jpeg;base64,${res.data}`,
    byteLength: res.data.length,
  };
}

export async function detectHighRiskAction(
  name: string,
  args: Record<string, unknown>,
  tabId: number | null,
  signal?: AbortSignal,
): Promise<string | null> {
  if (name === 'evaluate') {
    return '即将在当前网页执行自定义 JavaScript 代码';
  }
  if (name === 'manage_tab' && args.action === 'close') {
    return '即将关闭浏览器标签页';
  }
  if (name === 'fill' && args.submit) return '填写后将提交表单';
  if (name === 'press_key' && /(^|[+\s])(enter|return|space)(?=$|[+\s])/i.test(String(args.keys ?? '')))
    return '回车或空格可能提交表单、发送内容或激活当前按钮';
  if (name === 'handle_dialog' && args.action !== 'dismiss') return '即将确认网页弹窗，可能提交或删除内容';
  if (name === 'type_text' && /[\r\n]/.test(String(args.text ?? ''))) return '键入换行可能触发发送或提交';
  if (name === 'click' || name === 'fill') {
    const joined = JSON.stringify(args).toLowerCase();
    const risky = ['submit', 'pay', 'checkout', 'order', 'delete', 'remove', 'send', 'publish', '支付', '下单', '提交', '删除', '发送', '发布', '确认购买'];
    if (risky.some((k) => joined.includes(k))) {
      return `该操作可能触发提交、发送、删除或支付行为（${name}: ${String(args.target ?? '')}）`;
    }
  }
  if (name === 'click' || name === 'fill') {
    if (tabId === null) return '无法检查当前目标元素的实际作用，需要确认后操作';
    let objectId: string | undefined;
    try {
      await attachTab(tabId, signal);
      const resolved = await resolveTargetObjectId(tabId, String(args.target ?? ''), '审批检查', signal);
      objectId = resolved.objectId;
      const risk = await callFunctionOnElement<string | null>(tabId, objectId, `function() {
        const el = this.closest('button,input,[role="button"],a') || this;
        const isSubmit = (el.tagName === 'BUTTON' && el.type === 'submit' && el.form)
          || (el.tagName === 'INPUT' && ['submit','image'].includes(el.type));
        if (isSubmit) return '目标是实际的表单提交按钮';
        const label = [el.textContent, el.getAttribute('aria-label'), el.getAttribute('title'),
          el.getAttribute('value'), el.getAttribute('onclick')].filter(Boolean).join(' ');
        return /submit|pay|checkout|order|delete|remove|send|publish|requestSubmit|支付|下单|提交|删除|发送|发布|确认购买/i.test(label)
          ? '目标元素可能触发提交、发送、删除或支付：' + label.slice(0, 100) : null;
      }`, '审批检查', undefined, signal);
      return risk;
    } catch (error) {
      if (signal?.aborted) throw error;
      return '无法读取目标元素的实际作用，需要确认后操作';
    } finally { if (objectId) await releaseObject(tabId, objectId); }
  }
  return null;
}

export async function executeBrowserTool(
  name: string,
  args: Record<string, unknown>,
  ctx: ToolExecutionContext,
): Promise<ToolExecutionResult> {
  const signal = ctx.signal;
  signal.throwIfAborted();

  if (name === 'update_plan') {
    const rawSteps = Array.isArray(args.steps) ? args.steps : [];
    const normalizePlanStatus = (raw: unknown): PlanStep['status'] => {
      const st = String(raw ?? 'pending').trim().toLowerCase().replace(/[\s-]+/g, '_');
      if (
        st === 'completed' ||
        st === 'complete' ||
        st === 'done' ||
        st === 'finished' ||
        st === 'success' ||
        st === 'succeeded'
      ) {
        return 'completed';
      }
      if (
        st === 'in_progress' ||
        st === 'inprogress' ||
        st === 'running' ||
        st === 'active' ||
        st === 'doing' ||
        st === 'current' ||
        st === 'working'
      ) {
        return 'in_progress';
      }
      if (st === 'failed' || st === 'fail' || st === 'error' || st === 'aborted') {
        return 'failed';
      }
      return 'pending';
    };

    const parsedSteps: PlanStep[] = rawSteps.map((s, idx) => {
      const obj = (s ?? {}) as Record<string, unknown>;
      const validStatus = normalizePlanStatus(obj.status);
      return {
        id: String(obj.id ?? idx + 1).trim() || String(idx + 1),
        title: String(obj.title ?? `步骤 ${idx + 1}`).trim() || `步骤 ${idx + 1}`,
        status: validStatus,
        ...(typeof obj.note === 'string' && obj.note.trim() ? { note: obj.note.trim() } : {}),
      };
    });

    const dedupMap = new Map<string, PlanStep>();
    for (const step of parsedSteps) {
      dedupMap.set(step.id, step);
    }
    let finalSteps = [...dedupMap.values()];

    const prev = ctx.currentPlan ?? [];
    if (prev.length > 0 && finalSteps.length > 0 && finalSteps.length < prev.length) {
      const allMatchExisting = finalSteps.every((inc) =>
        prev.some((p) => p.id === inc.id || p.title === inc.title),
      );
      if (allMatchExisting) {
        finalSteps = prev.map((p) => {
          const match = finalSteps.find((inc) => inc.id === p.id || inc.title === p.title);
          return match ? { ...p, ...match, id: p.id } : p;
        });
      }
    }

    ctx.onPlanUpdate(finalSteps);
    const done = finalSteps.filter((s) => s.status === 'completed').length;
    const active = finalSteps.find((s) => s.status === 'in_progress');
    return {
      output: { ok: true, stepCount: finalSteps.length, completed: done },
      summary: active
        ? `共 ${finalSteps.length} 步，当前：${active.title}`
        : `已更新 ${finalSteps.length} 步计划（已完成 ${done}/${finalSteps.length} 步）`,
    };
  }

  if (name === 'finish_task') {
    const rawStatus = String(args.status ?? 'success');
    const status: 'success' | 'partial' | 'failed' =
      rawStatus === 'partial' || rawStatus === 'failed' ? rawStatus : 'success';
    const summary = String(args.summary ?? '任务已结束');
    const details = typeof args.details === 'string' ? args.details : undefined;
    ctx.onFinish({ status, summary, details });
    return {
      output: { ok: true, status, summary, details },
      summary,
      isTerminal: true,
    };
  }

  if (name === 'list_tabs') {
    const tabs = await browser.tabs.query({});
    const formatted = tabs.map((t) => ({
      tabId: t.id,
      title: t.title ?? '',
      url: t.url ?? '',
      active: Boolean(t.active),
      windowId: t.windowId,
      groupId: t.groupId,
    }));
    return {
      output: { count: formatted.length, currentAgentTabId: ctx.tabId, tabs: formatted },
      summary: `当前共有 ${formatted.length} 个标签页`,
    };
  }

  if (name === 'manage_tab') {
    const action = String(args.action ?? '');
    if (action === 'create') {
      const url = typeof args.url === 'string' && args.url.trim() ? args.url.trim() : 'about:blank';
      const created = await browser.tabs.create({ url, active: !ctx.background });
      if (!created.id) throw new Error('创建标签页失败');
      ctx.setTabId(created.id, true);
      if (url !== 'about:blank' && !isRestrictedUrl(url)) {
        await waitForTabLoad(created.id, signal);
        await attachTab(created.id, signal);
        await setActiveTabVisual(created.id, true, '已切换到新标签页');
      }
      return {
        output: { ok: true, action, tabId: created.id, url: created.url ?? url },
        summary: `已新建标签页 #${created.id}${url !== 'about:blank' ? ` (${url})` : ''}`,
        mutatedPage: true,
      };
    }

    if (action === 'switch') {
      const targetId = Number(args.tab_id);
      if (!Number.isFinite(targetId)) throw new Error('manage_tab(switch): 需要提供有效的 tab_id');
      const tab = await browser.tabs.get(targetId);
      ctx.setTabId(targetId);
      if (!ctx.background && tab?.windowId) {
        await browser.tabs.update(targetId, { active: true });
        await browser.windows.update(tab.windowId, { focused: true }).catch(() => {});
      }
      if (tab?.url && !isRestrictedUrl(tab.url)) {
        await attachTab(targetId, signal).catch(() => {});
        await setActiveTabVisual(targetId, true, 'Agent 已切换到此标签页');
      }
      return {
        output: { ok: true, action, tabId: targetId, title: tab?.title ?? '', url: tab?.url ?? '' },
        summary: `已切换到标签页：${tab?.title || `#${targetId}`}`,
        mutatedPage: true,
      };
    }

    if (action === 'close') {
      const targetId = args.tab_id !== undefined ? Number(args.tab_id) : await resolveActiveTabId(ctx);
      if (ctx.tabId === targetId) ctx.setTabId(null);
      try {
        await browser.tabs.remove(targetId);
        clearTabRefs(targetId);
      } catch (error) {
        if (ctx.tabId === targetId) ctx.setTabId(targetId);
        throw error;
      }
      return {
        output: { ok: true, action, closedTabId: targetId },
        summary: `已关闭标签页 #${targetId}`,
      };
    }

    if (action === 'group') {
      const ids = Array.isArray(args.tab_ids)
        ? args.tab_ids.map(Number).filter(Number.isFinite)
        : [await resolveActiveTabId(ctx)];
      if (ids.length === 0) throw new Error('manage_tab(group): 需要至少一个 tab_id');
      const groupId = await browser.tabs.group({ tabIds: ids as [number, ...number[]] });
      const title = typeof args.group_title === 'string' ? args.group_title : 'Agent 任务';
      const color = (typeof args.group_color === 'string' ? args.group_color : 'blue') as Browser.tabGroups.Color;
      await browser.tabGroups.update(groupId, { title, color });
      return {
        output: { ok: true, action, groupId, tabIds: ids, title, color },
        summary: `已将 ${ids.length} 个标签页归入分组「${title}」`,
      };
    }

    const tabId = args.tab_id !== undefined ? Number(args.tab_id) : await resolveActiveTabId(ctx);
    if (action === 'reload') {
      await browser.tabs.reload(tabId);
      await waitForTabLoad(tabId, signal);
      clearTabRefs(tabId);
      return {
        output: { ok: true, action, tabId },
        summary: `已刷新标签页 #${tabId}`,
        mutatedPage: true,
      };
    }
    if (action === 'back') {
      await browser.tabs.goBack(tabId);
      await sleep(500, signal);
      clearTabRefs(tabId);
      const t = await browser.tabs.get(tabId);
      return {
        output: { ok: true, action, tabId, url: t.url ?? '', title: t.title ?? '' },
        summary: `已后退到：${t.title || t.url || `#${tabId}`}`,
        mutatedPage: true,
      };
    }
    if (action === 'forward') {
      await browser.tabs.goForward(tabId);
      await sleep(500, signal);
      clearTabRefs(tabId);
      const t = await browser.tabs.get(tabId);
      return {
        output: { ok: true, action, tabId, url: t.url ?? '', title: t.title ?? '' },
        summary: `已前进到：${t.title || t.url || `#${tabId}`}`,
        mutatedPage: true,
      };
    }
    throw new Error(`manage_tab: 不支持的操作 "${action}"`);
  }

  if (name === 'navigate') {
    let url = String(args.url ?? '').trim();
    if (!url) throw new Error('navigate: url 不能为空');
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) {
      url = `https://${url}`;
    }
    const openNew = Boolean(args.new_tab);
    let tabId: number;

    if (openNew) {
      const created = await browser.tabs.create({ url, active: !ctx.background });
      if (!created.id) throw new Error('navigate: 创建标签页失败');
      tabId = created.id;
      ctx.setTabId(tabId, true);
    } else {
      const curId = await resolveActiveTabId(ctx);
      const curTab = await browser.tabs.get(curId);
      if (isRestrictedUrl(curTab.url)) {
        const created = await browser.tabs.create({ url, active: !ctx.background });
        if (!created.id) throw new Error('navigate: 创建标签页失败');
        tabId = created.id;
        ctx.setTabId(tabId, true);
      } else {
        tabId = curId;
        await attachTab(tabId, signal);
        await sendCDP(tabId, 'Page.navigate', { url }, { signal });
      }
    }

    clearTabRefs(tabId);
    await waitForTabLoad(tabId, signal);
    await sleep(300, signal);
    const updated = await browser.tabs.get(tabId);
    if (!isRestrictedUrl(updated.url)) {
      await attachTab(tabId, signal).catch(() => {});
      await setActiveTabVisual(tabId, true, '页面已打开');
    }

    return {
      output: { ok: true, tabId, url: updated.url ?? url, title: updated.title ?? '' },
      summary: `已打开 ${updated.title || updated.url || url}`,
      mutatedPage: true,
    };
  }

  // All remaining tools operate on the active controlled tab via CDP
  const tabId = await resolveActiveTabId(ctx);
  const controlledTab = await browser.tabs.get(tabId);
  if (isRestrictedUrl(controlledTab.url)) throw new Error(
    `当前页 ${controlledTab.url} 是浏览器内置或受限页，不能读取、截图或执行页面操作。请停止对该页重试并向用户说明；打开普通网页不代表读到了该页。`,
  );

  const execute = async (): Promise<ToolExecutionResult> => {
    if (name === 'handle_dialog') {
      const accept = String(args.action) !== 'dismiss';
      const promptText = typeof args.prompt_text === 'string' ? args.prompt_text : undefined;
      await handleJavaScriptDialog(tabId, accept, promptText, signal);
      return {
        output: { ok: true, action: accept ? 'accept' : 'dismiss' },
        summary: accept ? '已确认页面弹窗' : '已取消页面弹窗',
        mutatedPage: true,
      };
    }

    await attachTab(tabId, signal);

    if (name === 'snapshot') {
      await setActiveTabVisual(tabId, true, '正在读取页面结构…');
      const filter = args.filter === 'interactive' ? 'interactive' : 'all';
      const maxChars = typeof args.max_chars === 'number' ? args.max_chars : 16_000;
      const snap = await captureSnapshot(tabId, { filter, maxChars, signal });
      return {
        output: {
          url: snap.url,
          title: snap.title,
          tabId: snap.tabId,
          viewport: snap.viewport,
          interactiveCount: snap.interactiveCount,
          truncated: snap.truncated,
          tree: snap.tree,
        },
        summary: `已读取页面结构（${snap.interactiveCount} 个可交互元素，滚动进度 ${snap.viewport.scrollPercent}%）`,
      };
    }

    if (name === 'read_page') {
      await setActiveTabVisual(tabId, true, '正在提取页面正文…');
      const maxChars = typeof args.max_chars === 'number' ? args.max_chars : 14_000;
      const page = await readReadablePage(tabId, maxChars, signal);
      return {
        output: page,
        summary: `已提取正文（${page.text.length}/${page.totalChars} 字，${page.headings.length} 个标题）`,
      };
    }

    if (name === 'find_elements') {
      const query = String(args.query ?? '');
      const limit = typeof args.limit === 'number' ? args.limit : 20;
      const found = await findElementsInAXTree(tabId, query, limit, signal);
      return {
        output: found,
        summary: `查找「${query}」命中 ${found.totalMatches} 个元素`,
      };
    }

    if (name === 'screenshot') {
      const target = typeof args.target === 'string' && args.target.trim() ? args.target.trim() : undefined;
      const quality = typeof args.quality === 'number' ? args.quality : 68;
      const shot = await captureViewportScreenshot(tabId, { target, quality, signal });
      return {
        output: {
          ok: true,
          captured: target ? `element:${target}` : 'viewport',
          sizeKB: Math.round((shot.byteLength * 3) / 4 / 1024),
          note: '截图已附带在下一条视觉消息中，请结合图像与页面结构继续推理。',
        },
        summary: target ? `已截取元素 ${target} 画面` : `已截取当前视口画面（约 ${Math.round((shot.byteLength * 3) / 4 / 1024)} KB）`,
        screenshotDataUrl: shot.dataUrl,
      };
    }

    if (name === 'click') {
      const target = String(args.target ?? '');
      const doubleClick = Boolean(args.double_click);
      const { objectId } = await resolveTargetObjectId(tabId, target, 'click', signal);
      try {
        const inspect = await callFunctionOnElement<{
          ready: boolean;
          reason: string;
          x: number;
          y: number;
          rect: { left: number; top: number; width: number; height: number };
          tag: string;
          text: string;
          blocker?: string;
        }>(
          tabId,
          objectId,
          `function() {
            const parentOf = (el) => el.assignedSlot || el.parentElement || (el.getRootNode && el.getRootNode().host) || null;
            this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const rect = this.getBoundingClientRect();
            const style = getComputedStyle(this);
            const tag = this.tagName;
            const text = (this.innerText || this.textContent || this.getAttribute('aria-label') || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
            if (style.visibility === 'hidden' || rect.width <= 0 || rect.height <= 0) {
              return { ready: false, reason: 'not_visible', x: 0, y: 0, rect: { left: 0, top: 0, width: 0, height: 0 }, tag, text };
            }
            const left = Math.max(0, rect.left);
            const top = Math.max(0, rect.top);
            const right = Math.min(window.innerWidth, rect.right);
            const bottom = Math.min(window.innerHeight, rect.bottom);
            if (right <= left || bottom <= top) {
              return { ready: false, reason: 'outside_viewport', x: 0, y: 0, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, tag, text };
            }
            const x = (left + right) / 2;
            const y = (top + bottom) / 2;
            const roots = [];
            for (let cur = this; cur; cur = parentOf(cur)) {
              const r = cur.getRootNode && cur.getRootNode();
              if (r && r.host && !roots.includes(r)) roots.unshift(r);
            }
            roots.unshift(document);
            let hit = null;
            for (const r of roots) {
              if (hit && hit !== r.host) break;
              hit = r.elementFromPoint(x, y);
            }
            let matched = false;
            for (let cur = hit; cur; cur = parentOf(cur)) {
              if (cur === this) { matched = true; break; }
            }
            return {
              ready: matched,
              reason: matched ? 'ready' : 'intercepted',
              x,
              y,
              rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
              tag,
              text,
              blocker: matched ? undefined : (hit ? hit.tagName.toLowerCase() + (hit.id ? '#' + hit.id : '') : 'unknown'),
            };
          }`,
          'click',
          undefined,
          signal,
        );

        const label = inspect.text || inspect.tag || target;
        if (inspect.ready) {
          await showActionVisual(tabId, inspect.x, inspect.y, inspect.rect, `正在点击：${label.slice(0, 24)}`, true);
          await sendCDP(tabId, 'Input.dispatchMouseEvent', {
            type: 'mouseMoved',
            x: inspect.x,
            y: inspect.y,
            button: 'none',
            buttons: 0,
          }, { signal });
          const clickCount = doubleClick ? 2 : 1;
          for (let c = 1; c <= clickCount; c++) {
            await sendCDP(tabId, 'Input.dispatchMouseEvent', {
              type: 'mousePressed',
              x: inspect.x,
              y: inspect.y,
              button: 'left',
              buttons: 1,
              clickCount: c,
            }, { signal });
            await sendCDP(tabId, 'Input.dispatchMouseEvent', {
              type: 'mouseReleased',
              x: inspect.x,
              y: inspect.y,
              button: 'left',
              buttons: 0,
              clickCount: c,
            }, { signal });
          }
        } else {
          // Graceful DOM click fallback when partially overlaid or inside custom wrapper
          await showActionVisual(
            tabId,
            inspect.x || 20,
            inspect.y || 20,
            inspect.rect,
            `正在点击：${label.slice(0, 24)}`,
            true,
          );
          await callFunctionOnElement(
            tabId,
            objectId,
            'function() { this.click(); }',
            'click',
            undefined,
            signal,
          );
        }

        await sleep(320, signal);
        const tabAfter = await browser.tabs.get(tabId);
        return {
          output: {
            ok: true,
            target,
            tag: inspect.tag,
            text: inspect.text,
            mode: inspect.ready ? 'cdp_mouse' : `dom_fallback(${inspect.reason})`,
            currentUrl: tabAfter.url ?? '',
            currentTitle: tabAfter.title ?? '',
          },
          summary: `已点击 ${inspect.text ? `「${inspect.text.slice(0, 30)}」` : target}`,
          mutatedPage: true,
        };
      } finally {
        await releaseObject(tabId, objectId);
      }
    }

    if (name === 'fill') {
      const target = String(args.target ?? '');
      const value = String(args.value ?? '');
      const submit = Boolean(args.submit);
      const { objectId } = await resolveTargetObjectId(tabId, target, 'fill', signal);
      try {
        const res = await callFunctionOnElement<{
          ok?: boolean;
          mode?: string;
          tag?: string;
          rect?: { left: number; top: number; width: number; height: number };
          x?: number;
          y?: number;
          error?: string;
        }>(
          tabId,
          objectId,
          `function(val) {
            this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
            const rect = this.getBoundingClientRect();
            const x = rect.left + rect.width / 2;
            const y = rect.top + rect.height / 2;
            this.focus();
            if (this.isContentEditable) {
              const sel = window.getSelection();
              if (sel) {
                const range = document.createRange();
                range.selectNodeContents(this);
                sel.removeAllRanges();
                sel.addRange(range);
              }
              let inserted = false;
              try { inserted = document.execCommand('insertText', false, val); } catch {}
              if (!inserted) {
                this.textContent = val;
                this.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: val, bubbles: true }));
              }
              return { ok: true, mode: 'contenteditable', tag: this.tagName, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, x, y };
            }
            const isInput = this instanceof HTMLInputElement;
            const isTextarea = this instanceof HTMLTextAreaElement;
            if (!isInput && !isTextarea) {
              return { error: 'fill: 目标不是原生 input/textarea 或 contenteditable 元素，请先 click 聚焦后改用 type_text。' };
            }
            const setter = Object.getOwnPropertyDescriptor(
              isInput ? window.HTMLInputElement.prototype : window.HTMLTextAreaElement.prototype,
              'value'
            )?.set;
            if (setter) setter.call(this, val);
            else this.value = val;
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.dispatchEvent(new Event('change', { bubbles: true }));
            return { ok: true, mode: 'native_setter', tag: this.tagName, rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height }, x, y };
          }`,
          'fill',
          [{ value }],
          signal,
        );

        if (res.rect && typeof res.x === 'number' && typeof res.y === 'number') {
          await showActionVisual(tabId, res.x, res.y, res.rect, `已输入：${value.slice(0, 20)}`, false);
        }

        if (submit) {
          await sleep(120, signal);
          await dispatchKeysSequence(tabId, 'Enter', 1, signal);
          await sleep(450, signal);
        }

        return {
          output: { ok: true, target, length: value.length, mode: res.mode, submitted: submit },
          summary: `已在 ${target} 填入「${value.slice(0, 32)}${value.length > 32 ? '…' : ''}」${submit ? ' 并回车提交' : ''}`,
          mutatedPage: true,
        };
      } finally {
        await releaseObject(tabId, objectId);
      }
    }

    if (name === 'type_text') {
      const text = String(args.text ?? '');
      await sendCDP(tabId, 'Input.insertText', { text }, { signal });
      return {
        output: { ok: true, length: text.length },
        summary: `已键入「${text.slice(0, 32)}${text.length > 32 ? '…' : ''}」`,
        mutatedPage: true,
      };
    }

    if (name === 'press_key') {
      const keys = String(args.keys ?? '');
      const repeat = Math.min(Math.max(Number(args.repeat ?? 1), 1), 20);
      const count = await dispatchKeysSequence(tabId, keys, repeat, signal);
      await sleep(250, signal);
      return {
        output: { ok: true, keys, dispatched: count },
        summary: `已发送按键 ${keys}${repeat > 1 ? ` ×${repeat}` : ''}`,
        mutatedPage: true,
      };
    }

    if (name === 'select_option') {
      const target = String(args.target ?? '');
      const value = String(args.value ?? '');
      const { objectId } = await resolveTargetObjectId(tabId, target, 'select_option', signal);
      try {
        const res = await callFunctionOnElement<{ selectedValue: string; selectedText: string }>(
          tabId,
          objectId,
          `function(val) {
            if (!(this instanceof HTMLSelectElement)) {
              return { error: 'select_option: 目标不是 <select> 下拉框，请改用 click 点击自定义下拉选项。' };
            }
            const lower = String(val).trim().toLowerCase();
            const opt = Array.from(this.options).find(
              (o) => o.value === val || o.value.toLowerCase() === lower || o.text.trim().toLowerCase() === lower || o.text.trim().toLowerCase().includes(lower)
            );
            if (!opt) {
              return { error: 'select_option: 找不到选项 "' + val + '"，可选值：' + Array.from(this.options).slice(0, 15).map((o) => o.text.trim()).join(', ') };
            }
            this.value = opt.value;
            this.dispatchEvent(new Event('input', { bubbles: true }));
            this.dispatchEvent(new Event('change', { bubbles: true }));
            return { selectedValue: opt.value, selectedText: opt.text.trim() };
          }`,
          'select_option',
          [{ value }],
          signal,
        );
        return {
          output: { ok: true, target, ...res },
          summary: `已选择「${res.selectedText}」`,
          mutatedPage: true,
        };
      } finally {
        await releaseObject(tabId, objectId);
      }
    }

    if (name === 'scroll') {
      const target = typeof args.target === 'string' && args.target.trim() ? args.target.trim() : undefined;
      const text = typeof args.text === 'string' && args.text.trim() ? args.text.trim() : undefined;

      if (target) {
        const { objectId } = await resolveTargetObjectId(tabId, target, 'scroll', signal);
        try {
          const pos = await callFunctionOnElement<{ x: number; y: number }>(
            tabId,
            objectId,
            `function() {
              this.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
              const r = this.getBoundingClientRect();
              return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }`,
            'scroll',
            undefined,
            signal,
          );
          return {
            output: { ok: true, scrolledToTarget: target, ...pos },
            summary: `已滚动至元素 ${target}`,
            mutatedPage: true,
          };
        } finally {
          await releaseObject(tabId, objectId);
        }
      }

      if (text) {
        const res = await sendCDP<{ result?: { value?: { found: boolean; scrollY?: number } } }>(
          tabId,
          'Runtime.evaluate',
          {
            expression: `(() => {
              const q = ${JSON.stringify(text.toLowerCase())};
              const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
              let node;
              while ((node = walker.nextNode())) {
                if ((node.textContent || '').toLowerCase().includes(q)) {
                  const el = node.parentElement;
                  if (el && el.getClientRects().length > 0) {
                    el.scrollIntoView({ block: 'center', behavior: 'instant' });
                    return { found: true, scrollY: Math.round(window.scrollY) };
                  }
                }
              }
              return { found: false };
            })()`,
            returnByValue: true,
          },
          { signal },
        );
        const found = res.result?.value?.found;
        return {
          output: { ok: Boolean(found), text, ...(res.result?.value ?? {}) },
          summary: found ? `已滚动到包含「${text.slice(0, 24)}」的位置` : `页面中未找到包含「${text.slice(0, 24)}」的文本`,
          mutatedPage: Boolean(found),
        };
      }

      const direction = String(args.direction ?? 'down');
      const amount = typeof args.amount === 'number' && args.amount > 0 ? args.amount : null;
      const res = await sendCDP<{ result?: { value?: Record<string, number> } }>(
        tabId,
        'Runtime.evaluate',
        {
          expression: `(() => {
            const doc = document.documentElement;
            const step = ${amount ?? 'Math.round(window.innerHeight * 0.78)'};
            const dir = ${JSON.stringify(direction)};
            if (dir === 'top') window.scrollTo(0, 0);
            else if (dir === 'bottom') window.scrollTo(0, Math.max(doc.scrollHeight, document.body?.scrollHeight || 0));
            else if (dir === 'up') window.scrollBy(0, -step);
            else window.scrollBy(0, step);
            const scrollY = Math.round(window.scrollY || doc.scrollTop || 0);
            const scrollHeight = Math.round(Math.max(doc.scrollHeight, document.body?.scrollHeight || 0));
            const vh = Math.round(window.innerHeight || 0);
            const pct = scrollHeight <= vh ? 100 : Math.min(100, Math.round((scrollY / Math.max(1, scrollHeight - vh)) * 100));
            return { scrollY, scrollHeight, viewportHeight: vh, scrollPercent: pct };
          })()`,
          returnByValue: true,
        },
        { signal },
      );
      const v = res.result?.value ?? {};
      const dirLabel: Record<string, string> = { down: '向下', up: '向上', top: '顶部', bottom: '底部' };
      return {
        output: { ok: true, direction, ...v },
        summary: `已滚动页面（${dirLabel[direction] ?? direction}，当前进度 ${v.scrollPercent ?? 0}%）`,
        mutatedPage: true,
      };
    }

    if (name === 'wait') {
      const targetText = typeof args.text === 'string' && args.text.trim() ? args.text.trim() : undefined;
      const targetSel = typeof args.selector === 'string' && args.selector.trim() ? args.selector.trim() : undefined;
      const ms = Math.min(Math.max(Number(args.ms ?? (targetText || targetSel ? 10_000 : 1000)), 100), 10_000);

      if (!targetText && !targetSel) {
        await sleep(ms, signal);
        return {
          output: { ok: true, waitedMs: ms },
          summary: `已等待 ${ms} ms`,
        };
      }

      const start = Date.now();
      while (Date.now() - start < ms) {
        const res = await sendCDP<{ result?: { value?: boolean } }>(
          tabId,
          'Runtime.evaluate',
          {
            expression: `(() => {
              const sel = ${JSON.stringify(targetSel ?? null)};
              const txt = ${JSON.stringify(targetText ? targetText.toLowerCase() : null)};
              if (sel && document.querySelector(sel)) return true;
              if (txt && (document.body?.innerText || '').toLowerCase().includes(txt)) return true;
              return false;
            })()`,
            returnByValue: true,
          },
          { signal },
        );
        if (res.result?.value === true) {
          const elapsed = Date.now() - start;
          return {
            output: { ok: true, matched: true, elapsedMs: elapsed },
            summary: `目标内容已出现（耗时 ${elapsed} ms）`,
          };
        }
        await sleep(300, signal);
      }
      return {
        output: { ok: false, matched: false, waitedMs: ms },
        summary: `等待 ${ms} ms 后仍未出现目标内容`,
      };
    }

    if (name === 'evaluate') {
      const code = String(args.code ?? '').trim();
      if (!code) throw new Error('evaluate: code 不能为空');
      const maxChars = 8000;
      const wrapped = `(async () => {
        const __v = await (${code});
        let __s;
        try { __s = JSON.stringify(__v); } catch { __s = undefined; }
        if (typeof __s !== 'string') __s = String(__v);
        return { json: __s.slice(0, ${maxChars}), total: __s.length };
      })()`;
      const res = await sendCDP<{
        result?: { value?: { json?: string; total?: number } };
        exceptionDetails?: { text?: string; exception?: { description?: string } };
      }>(
        tabId,
        'Runtime.evaluate',
        { expression: wrapped, returnByValue: true, awaitPromise: true },
        { signal },
      );
      if (res.exceptionDetails) {
        throw new Error(`evaluate: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}。请优先改用 read_page / snapshot；取文本用 String(el.textContent ?? '')，检查缺失属性，勿重复运行原脚本。`);
      }
      const rawJson = res.result?.value?.json ?? '';
      const total = res.result?.value?.total ?? rawJson.length;
      let parsed: unknown = rawJson;
      try {
        parsed = JSON.parse(rawJson);
      } catch {
        // Keep string
      }
      return {
        output: { ok: true, value: parsed, truncated: total > rawJson.length, totalChars: total },
        summary: `已执行脚本并返回结果（${rawJson.length} 字符）`,
      };
    }

    throw new Error(`未知工具: ${name}`);
  };
  return ctx.lockedTabId === tabId ? execute() : withTabLock(tabId, execute);
}
