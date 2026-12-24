import { bindCloudTransfer } from './cloud-transfer.js';
import { insertComponent, loadComponentStyle } from '../../ui/component-slots.js';

export function bindCloudToolSettings($, providers) {
  const transfers = new Map();
  loadComponentStyle(new URL('./cloud-tool-settings.css', import.meta.url));
  insertComponent('cloud-settings', `
    <section class="settings-section" id="cloud-providers-section">
      <h3>第三方服务</h3>
      <div class="settings-action">
        <button id="cloud-import" class="secondary-button small" type="button">导入配置包</button>
        <button id="cloud-export" class="secondary-button small" type="button">导出配置包</button>
        <input id="cloud-file" type="file" accept=".json" hidden>
      </div>
      <p class="settings-note" role="status" id="cloud-transfer-note"></p>
      <div class="cloud-provider-list"></div>
    </section>`, 'cloud-tool-settings');
  const list = $('#cloud-providers-section .cloud-provider-list');
  if (!list) return;
  for (const { id, mount } of providers) {
    const section = document.createElement('div');
    section.id = `${id}-config-section`;
    section.className = 'cloud-provider-item';
    list.append(section);
    try {
      mount({ id, $, section, transfers });
    } catch (error) {
      transfers.delete(id);
      section.remove();
      console.error(`组件 ${id} 设置初始化失败`, error);
    }
  }
  if (!list.childElementCount) {
    $('#cloud-providers-section').remove();
    return;
  }
  bindCloudTransfer($, transfers);
  const tab = $('[data-settings-tab="cloud"]');
  if (tab) {
    if (!list.querySelector(':scope > :not([data-video-tool])')) tab.dataset.videoTool = '';
    tab.classList.remove('hidden');
  }
}
