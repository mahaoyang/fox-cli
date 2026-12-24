import { bindCloudTransfer } from './cloud-transfer.js';
import { insertComponent, loadComponentStyle } from '../../ui/component-slots.js';

export function bindCloudToolSettings($, providers) {
  const transfers = new Map();
  loadComponentStyle(new URL('./cloud-tool-settings.css', import.meta.url));
  insertComponent('cloud-settings', `
    <div id="cloud-providers-section">
      <section class="settings-section">
        <div class="runtime-section-heading">
          <h3>第三方服务</h3>
          <div class="ui-row">
            <button id="cloud-import" class="secondary-button small" type="button">导入配置包</button>
            <button id="cloud-export" class="secondary-button small" type="button">导出配置包</button>
            <input id="cloud-file" type="file" accept=".json" hidden>
          </div>
        </div>
        <p class="settings-note" role="status" id="cloud-transfer-note"></p>
      </section>
      <div class="cloud-provider-groups"></div>
    </div>`, 'cloud-tool-settings');
  const list = $('#cloud-providers-section .cloud-provider-groups');
  if (!list) return;
  for (const [title, members] of Map.groupBy(providers, provider => provider.group)) {
    const group = document.createElement('section');
    group.className = 'settings-section cloud-provider-group';
    const heading = document.createElement('h3');
    heading.textContent = title;
    group.append(heading);
    list.append(group);
    for (const { id, mount } of members) {
      const section = document.createElement('div');
      section.id = `${id}-config-section`;
      section.className = 'cloud-provider-item';
      group.append(section);
      try {
        const transfer = mount({ id, section, $: selector => section.querySelector(selector) });
        if (transfer) transfers.set(id, transfer);
      } catch (error) {
        section.remove();
        console.error(`组件 ${id} 设置初始化失败`, error);
      }
    }
    const items = [...group.querySelectorAll(':scope > .cloud-provider-item')];
    if (!items.length) group.remove();
    // Hide the heading together with its services when all are video tools.
    else if (items.every(item => 'videoTool' in item.dataset)) group.dataset.videoTool = '';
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
