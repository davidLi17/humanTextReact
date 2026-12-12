import type { PilotPreferences } from './types';

export const PREFERENCES_KEY = 'bp_preferences_v1';
export const DEFAULT_PREFERENCES: PilotPreferences = { autoVision: false, approval: false, maxSteps: 25 };
export const SESSIONS_STORAGE_KEY = 'bp_agent_sessions_v1';
export const CURRENT_SESSION_KEY = 'bp_current_session_v1';
export const ACCEPTED_TASKS_KEY = 'bp_accepted_tasks_v1';
export const PANEL_PORT_NAME = 'bp-sidepanel-port';

export const TOOL_LABELS: Record<string, string> = {
  update_plan: '更新执行计划',
  snapshot: '读取页面结构',
  read_page: '提取页面正文',
  find_elements: '查找页面元素',
  screenshot: '截取页面画面',
  click: '点击元素',
  fill: '填写输入框',
  type_text: '键入文本',
  press_key: '发送按键',
  select_option: '选择下拉选项',
  scroll: '滚动页面',
  wait: '等待页面就绪',
  handle_dialog: '处理页面弹窗',
  evaluate: '执行页面脚本',
  navigate: '打开网页',
  list_tabs: '查看标签页列表',
  manage_tab: '管理标签页',
  finish_task: '总结任务结果',
};
