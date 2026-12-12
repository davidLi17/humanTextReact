import { SettingsUtils } from '@/entrypoints/shared/settingsUtils';
import { canUseDeepSeekWeb } from '@/entrypoints/shared/deepSeekWeb';
import { DEFAULT_PREFERENCES, PREFERENCES_KEY } from '../shared/defaults';
import type { AgentSettings, PilotPreferences } from '../shared/types';

async function readSettings(): Promise<AgentSettings> {
  const [config, stored] = await Promise.all([
    SettingsUtils.getSettings(), browser.storage.local.get(PREFERENCES_KEY),
  ]);
  const prefs = { ...DEFAULT_PREFERENCES, ...stored[PREFERENCES_KEY] as Partial<PilotPreferences> };
  return {
    model: 'deepseek-flash',
    baseUrl: config.baseUrl,
    apiKey: canUseDeepSeekWeb(config) ? config.apiKey : '',
    thinkingEnabled: config.thinkingEnabled,
    autoVision: prefs.autoVision,
    approvalMode: prefs.approval ? 'risk' : 'auto',
    maxSteps: prefs.maxSteps,
    contextWindowTokens: 1_000_000,
    compactionThreshold: 0.8,
    keepVisionImages: 2,
  };
}

export async function loadSettings() {
  const settings = await readSettings();
  if (!settings.apiKey) throw new Error('操作浏览器需要在设置中选择 DeepSeek 官方 Flash 并保存对应密钥。');
  return settings;
}

export async function diagnosticSettings() {
  const { apiKey, ...summary } = await readSettings();
  return { ...summary, apiKeyConfigured: Boolean(apiKey) };
}
