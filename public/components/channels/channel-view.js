import { insertComponent, loadComponentStyle } from '../../core/component-slots.js';

const stylesheet = new URL('./channel.css', import.meta.url);

export function mountChannelControls() {
  loadComponentStyle(stylesheet);
  insertComponent('composer-controls', `<span class="model-controls session-channel-controls hidden" data-video-tool><button id="session-channel-btn" type="button" class="text-button composer-action" title="选择当前会话关联的频道（选中后自动加载 channel-bridge）" aria-label="关联频道"><svg class="lucide yt-icon" aria-hidden="true"><use href="/icons.svg#youtube"></use></svg></button><button id="session-playlist-btn" type="button" class="text-button composer-action" title="选择当前会话默认播放列表" aria-label="默认播放列表" disabled><svg class="lucide" aria-hidden="true"><use href="/icons.svg#list-video"></use></svg><span class="session-playlist-label"></span></button><span id="session-channel-menu" class="effort-menu hidden"></span></span>`, 'channel-mount');
}

export function mountChannelDialogs() {
  loadComponentStyle(stylesheet);
  insertComponent('header-actions', `<button id="channels-open" data-video-tool class="icon-button" title="频道管理" aria-label="频道管理"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#play"></use></svg></button>`, 'channel-actions');
  insertComponent('dialogs', `<div id="channels-modal" class="modal hidden">
    <div class="modal-backdrop"></div>
    <div class="modal-card">
      <div class="modal-head">
        <h2>频道管理</h2>
        <button id="channels-close" class="icon-button" aria-label="关闭"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#x"></use></svg></button>
      </div>
      <div class="modal-content channels-body">
        <div class="channel-platform-tabs" role="tablist" aria-label="频道管理视图">
          <button class="channel-platform-tab active" type="button" role="tab" data-tab="channels" aria-selected="true">频道列表</button>
          <button class="channel-platform-tab" type="button" role="tab" data-tab="assets" aria-selected="false">IP 素材库</button>
          <button class="channel-platform-tab" type="button" role="tab" data-tab="keys" aria-selected="false">平台 Key 管理 <span id="channels-keys-count" class="channel-tab-count">0</span></button>
          <span id="channels-status-note" class="settings-note" style="margin-left:auto"></span>
        </div>

        <div id="channels-panel-channels" class="channels-panel">
          <div class="channel-subbar">
            <div id="channels-creds-badges" class="channel-badges-row"></div>
            <div class="channel-actions-row" style="margin-top:0">
              <button id="channel-bundle-export" class="secondary-button small" type="button" title="导出全部平台 Key、频道、代理、OAuth Token 与 IP 素材库">导出全量</button>
              <label id="channel-bundle-import-label" class="secondary-button small" style="cursor:pointer" title="导入全量备份（冲突时可选择覆盖、重命名或跳过）"><span id="channel-bundle-import-text">导入全量</span><input id="channel-bundle-file" type="file" accept=".zip,application/zip" hidden /></label>
              <button id="channels-goto-keys" class="text-button" type="button">配置平台 Key →</button>
              <button id="channel-connect-btn" class="primary-button small" type="button">+ 新建频道</button>
            </div>
          </div>
          <div id="channel-import-progress" class="channel-export-progress channel-import-progress hidden"><div id="channel-import-progress-bar" class="channel-export-progress-bar"></div></div>
          <div id="channels-list" class="channels-list"></div>
        </div>

        <div id="channels-panel-assets" class="channels-panel hidden">
          <div class="asset-toolbar">
            <div class="asset-toolbar-filters">
              <select id="asset-filter-scope" class="asset-toolbar-select" title="按作用域筛选">
                <option value="all">全部素材</option>
                <option value="shared">仅全局共享</option>
                <option value="unassigned">待认领</option>
              </select>
              <select id="asset-filter-category" class="asset-toolbar-select" title="按分类筛选">
                <option value="">全部分类</option>
                <option value="character">人物 / 人设</option>
                <option value="bgm">背景音乐 (BGM)</option>
                <option value="sfx">音效 (SFX)</option>
                <option value="branding">片头 / Logo / 水印</option>
                <option value="template">封面 / 字体 / 模板</option>
                <option value="other">其他</option>
              </select>
            </div>
            <div class="asset-toolbar-actions">
              <button id="asset-open-dir-btn" class="asset-icon-btn" type="button" title="打开素材托管目录" aria-label="打开素材托管目录">
                <svg class="lucide" aria-hidden="true"><use href="/icons.svg#folder"></use></svg>
              </button>
              <button id="asset-refresh-btn" class="asset-icon-btn" type="button" title="刷新素材" aria-label="刷新素材">
                <svg class="lucide" aria-hidden="true"><use href="/icons.svg#rotate-ccw"></use></svg>
              </button>
              <button id="asset-open-add-btn" class="asset-icon-btn is-primary" type="button" title="添加素材" aria-label="添加素材">
                <svg class="lucide" aria-hidden="true"><use href="/icons.svg#plus"></use></svg>
              </button>
            </div>
          </div>
          <details class="settings-section" id="asset-maintenance">
            <summary>素材维护</summary>
            <div class="settings-action">
              <button type="button" class="secondary-button small" id="asset-audit">巡检素材</button>
              <button type="button" class="secondary-button small" id="asset-cleanup">清理预览</button>
            </div>
            <p id="asset-audit-status" class="settings-note" role="status"></p>
            <ul id="asset-audit-results"></ul>
            <div class="settings-action hidden" id="asset-transfer-controls">
              <select id="asset-transfer-source" aria-label="原频道"></select>
              <select id="asset-transfer-target" aria-label="迁移归属"></select>
              <button type="button" class="secondary-button small" id="asset-transfer">应用归属</button>
            </div>
          </details>
          <details class="settings-section asset-tree-section" id="channel-assets-tree-section" open>
            <summary>目录视图（自动发现）<span id="channel-assets-tree-count" class="asset-tree-count"></span></summary>
            <div id="channel-assets-tree" class="asset-tree"></div>
          </details>
          <div id="channel-assets-summary" class="channel-assets-summary"></div>
          <div id="channel-assets-review" class="asset-review-box hidden"></div>
          <div id="channel-assets-list" class="assets-grid"></div>
        </div>

        <div id="channels-panel-keys" class="channels-panel hidden">
          <div id="channel-key-dropzone" class="channel-dropzone">
            <div class="channel-dropzone-head">
              <b>添加平台 Key / API 配置</b>
              <span class="settings-note">支持直接粘贴内容，或拖入 .json / .txt 配置文件（同平台可保存多个 Key 并随时切换）</span>
            </div>
            <div class="channel-form-grid">
              <label class="channel-field">
                <span>平台</span>
                <select id="channel-key-platform">
                  <option value="youtube">YouTube</option>
                  <option value="bilibili">Bilibili</option>
                  <option value="tiktok">TikTok</option>
                  <option value="xiaohongshu">小红书</option>
                  <option value="x">X (Twitter)</option>
                  <option value="other">其他平台</option>
                </select>
              </label>
              <label class="channel-field">
                <span>配置类型</span>
                <select id="channel-key-kind">
                  <option value="api_key">API Key / Token</option>
                  <option value="oauth_json">OAuth / API 配置 JSON</option>
                  <option value="cookie">Cookie / Session</option>
                  <option value="other">其他凭据</option>
                </select>
              </label>
              <label class="channel-field full">
                <span>备注名称（可选，如：主 Key、备用项目 A）</span>
                <input id="channel-key-name" autocomplete="off" placeholder="留空则自动使用文件名或默认名称" />
              </label>
              <label class="channel-field full">
                <span>Key 或配置内容（可粘贴或将文件拖到此处）</span>
                <textarea id="channel-key-value" placeholder="粘贴规范凭据 youtube.json（Schema v1）、Google client_secret.json 或 API Key 原文，也可直接拖入文件"></textarea>
              </label>
            </div>
            <div class="channel-actions-row">
              <label class="secondary-button small" style="cursor:pointer">选择文件导入<input id="channel-key-file" type="file" accept=".json,.txt,.key,application/json,text/plain" hidden /></label>
              <button id="channel-key-export" class="secondary-button small" type="button">导出 youtube.json</button>
              <label class="checkbox-label inline-switch"><input id="channel-key-active" type="checkbox" role="switch" checked /> 保存后设为当前启用</label>
              <button id="channel-key-save" class="primary-button small" type="button" style="margin-left:auto">保存 Key</button>
            </div>
          </div>
          <div id="channel-keys-list" class="channels-list"></div>
        </div>
      </div>
    </div>
  </div>
  <div id="asset-add-modal" class="modal hidden">
    <div class="modal-backdrop"></div>
    <div class="modal-card" style="width:min(560px,92vw)">
      <div class="modal-head">
        <h2 id="asset-modal-title">添加长期 IP 素材</h2>
        <button id="asset-add-close" class="icon-button" aria-label="关闭"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#x"></use></svg></button>
      </div>
      <div class="modal-content" style="display:flex;flex-direction:column;gap:12px">
        <p class="settings-note" style="margin:0">全局共享层可供所有频道继承；频道专属层支持通过角色键（如 main_host / default_bgm）覆盖共享层。</p>
        <div class="channel-form-grid">
          <label id="asset-edit-name-field" class="channel-field hidden">
            <span>素材名称</span>
            <input id="asset-input-name" autocomplete="off" placeholder="素材名称" />
          </label>
          <label id="asset-edit-cat-field" class="channel-field hidden">
            <span>分类</span>
            <select id="asset-input-category">
              <option value="character">角色/形象</option>
              <option value="bgm">BGM/音乐</option>
              <option value="sfx">音效</option>
              <option value="intro_outro">片头/片尾</option>
              <option value="brand">品牌/Logo</option>
              <option value="font">字体</option>
              <option value="broll">常用画面</option>
              <option value="template">模板/预设</option>
              <option value="other">其他</option>
            </select>
          </label>
          <label class="channel-field">
            <span>归属层</span>
            <select id="asset-input-scope">
              <option value="shared">全局共享（多频道共用）</option>
              <option value="unassigned">待认领</option>
            </select>
          </label>
          <label class="channel-field">
            <span>角色/槽位键（可选，用于频道覆盖）</span>
            <input id="asset-input-role" autocomplete="off" placeholder="如 main_host / default_bgm" />
          </label>
          <label class="channel-field full">
            <span>使用说明（给 Agent 看，可选）</span>
            <input id="asset-input-notes" autocomplete="off" placeholder="如 建议音量 -18dB，片尾淡出" />
          </label>
        </div>
        <div id="channel-asset-dropzone" class="channel-asset-dropzone" tabindex="0" role="button" aria-label="拖入或点击选择素材文件">
          <input id="asset-file-input" type="file" multiple hidden />
          <b id="asset-dropzone-title">拖入素材文件到这里，或点击选择文件</b>
          <span class="settings-note">自动托管并智能归类；导入后下方可直接下拉改分类，不改即认可</span>
        </div>
        <div id="asset-recent-imported" class="asset-recent-imported hidden"></div>
        <div id="asset-edit-actions" class="channel-actions-row hidden" style="justify-content:flex-end">
          <button id="asset-edit-cancel" class="secondary-button small" type="button">取消</button>
          <button id="asset-edit-save" class="primary-button small" type="button">保存修改</button>
        </div>
      </div>
    </div>
  </div>
  <div id="channel-conflict-modal" class="modal hidden">
    <div class="modal-backdrop"></div>
    <div class="modal-card" style="width:min(460px,92vw)">
      <div class="modal-head">
        <h2>导入冲突</h2>
        <button id="channel-conflict-close" class="icon-button" aria-label="关闭"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#x"></use></svg></button>
      </div>
      <div class="modal-content" style="display:flex;flex-direction:column;gap:10px">
        <p id="channel-conflict-progress" class="settings-note" style="margin:0"></p>
        <p id="channel-conflict-label" style="margin:0;font-weight:500"></p>
        <p class="settings-note" style="margin:0">本地已存在同名项，请选择处理方式（重命名将保留本地项并另建副本）。</p>
      </div>
      <div class="modal-footer" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;justify-content:flex-end">
        <label id="channel-conflict-apply-all-wrap" class="checkbox-label" style="margin-right:auto;font-size:12px;cursor:pointer"><input id="channel-conflict-apply-all" type="checkbox"> 后续均按此处理</label>
        <button id="channel-conflict-skip" class="secondary-button small" type="button">跳过</button>
        <button id="channel-conflict-rename" class="secondary-button small" type="button">重命名</button>
        <button id="channel-conflict-overwrite" class="primary-button small" type="button">覆盖</button>
      </div>
    </div>
  </div>
  <div id="channel-comments-modal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="channel-comments-title">
    <div class="modal-backdrop"></div>
    <div class="modal-card">
      <div class="modal-head">
        <h2 id="channel-comments-title">视频评论</h2>
        <button type="button" class="modal-close" data-close-comments aria-label="关闭">×</button>
      </div>
      <div class="modal-content channel-comments-body">
        <div class="settings-note" data-comments-context></div>
        <div data-comments-list></div>
        <div class="settings-note" data-comments-status role="status"></div>
        <button type="button" class="compact-action hidden" data-more-comments>加载更多</button>
      </div>
    </div>
  </div>

  <div id="channel-export-modal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="channel-export-title">
    <div class="modal-backdrop"></div>
    <div class="modal-card" style="width:min(460px,92vw)">
      <div class="modal-head">
        <h2 id="channel-export-title">导出频道备份</h2>
        <button id="channel-export-close" class="icon-button" aria-label="关闭"><svg class="lucide" aria-hidden="true"><use href="/icons.svg#x"></use></svg></button>
      </div>
      <div class="modal-content" style="display:flex;flex-direction:column;gap:10px">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
          <p class="settings-note" style="margin:0">选择要导出的频道（含平台 Key、OAuth Token、头像与素材库）。</p>
          <label id="channel-export-select-all-wrap" class="checkbox-label" style="font-size:12px;cursor:pointer;flex-shrink:0"><span>全选</span><input id="channel-export-select-all" type="checkbox" role="switch" checked></label>
        </div>
        <div id="channel-export-list" style="display:flex;flex-direction:column;gap:8px;max-height:280px;overflow-y:auto"></div>
      </div>
      <div id="channel-export-progress" class="channel-export-progress hidden" aria-hidden="true"><div id="channel-export-progress-bar" class="channel-export-progress-bar"></div></div>
      <div class="modal-footer" style="display:flex;align-items:center;justify-content:flex-end;gap:8px">
        <button id="channel-export-cancel" class="secondary-button small" type="button">取消</button>
        <button id="channel-export-confirm" class="primary-button small" type="button">导出</button>
      </div>
    </div>
  </div>`, 'channel-dialogs');
}
