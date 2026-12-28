# Channel Bridge 0.1.29 默认行为审计

审计覆盖 Fox 挂载入口、桥接器现有 CLI、发布清单、字幕草稿脚本与后台同步。测试使用临时数据库、模拟的 YouTube 响应和实际随包安装的桥接器。未对真实频道做写入测试。

## 下游如何核对

1. `manifest --defaults` 从当前解析器列出命令、参数、选项与静态默认值。按需加命令名，如 `manifest --defaults video update`。这里的 null 通常表示未传参数，实际行为还取决于目标和线上状态。
2. 新视频用 `video publish --manifest 文件 --dry-run` 或 `video upload ... --dry-run` 查 `payload.language_plan`。预演写本地任务记录，不访问 YouTube。已有视频用 `video update ... --preview` 只读查询线上版本。检查 `decisions` 的值和来源、`actions` 的变更、`preserved` 的保留字段、`skipped` 的跳过项和 `blocked` 的冲突。
3. 覆盖默认值后重新预演。正式提交传 `--if-language-plan`，更新另传 `--if-revision`。计划包含目标、主要发布参数、译文和字幕摘要。视频和封面按路径绑定，排队期间再查文件状态。计划不能证明视频或封面在两次调用间字节完全一致。
4. 用 `video get ... --refresh` 和 `video captions ... --refresh` 回读。回执不明时先核对，不重传。桥接器可以比较差异，无法仅凭新旧快照推断谁写入了差异。

## 默认行为及覆盖方式

| 范围 | 审计结果和修改 | 调用方控制 |
| --- | --- | --- |
| 频道和认证 | 新建频道默认 zh。更新已有记录时不再重置原语言。保留 OAuth、频道归属和代理校验。离线预演不启动频道代理 | --language、channel verify、auth |
| 视频读取 | 列表默认 50，返回上限是否达到。视频及播放列表读取标明实时、缓存或混合来源及缓存年龄，默认有效期 60 秒 | --limit 0、--refresh |
| 新视频 | 默认私享、分类 28、开启订阅通知。儿童内容与推广默认为 false，合成媒体省略。只传 publish_at 会定时公开。拒绝冲突模式及字符串布尔值 | publish_mode、category_id、notify_subscribers、made_for_kids、paid_promotion、contains_synthetic_media |
| 文案和音频 | 文案继承频道，可显式关闭继承。音频不从标题推断。发布译文时明确原语种。源语言和目标语言不得混用 | default_language、default_audio_language、--no-default-lang |
| 字幕和翻译 | 移除频道及单期授权开关。草稿不自动上传。整期清单有候选项时明确选择，空对象全部跳过。更新时只接受指定翻译字段。显式传空字符串可清空译文简介。保留其他译文，无自动补齐 | language_selection、--localizations、--caption、--caption-name、--caption-draft |
| 视频编辑 | 未传字段按线上状态保留。可传许可、嵌入和统计可见性。定时支持版本校验，显式修改可见性会清空旧定时，预览列出变更前后的时间。立即公开、改私享、删除等确认规则保留 | --license、--[no-]embeddable、--[no-]public-stats-viewable、--if-revision |
| 播放列表 | 新建改为默认私享，Fox UI 同步调整。Fox 拉取全部列表。CLI 列表保留原语种与译文 | --privacy、--max-results 0 |
| 往期和归档 | 扩大同步范围时不沿用较小查询的时间戳。查重默认扫描最近 500 期并保存决策。已开期上传成功默认归档 | --force、--max-age、--history-limit 0、--no-save、--no-archive 或 archive=false |
| 返工重新登记 | 已绑定的单期重传后保留原登记，暂缓归档。重新登记默认联网核对新视频并预览，执行时排队复核，保留原期号和人工摘要。同步排除已替换 ID | memory rebind、--apply、memory archive |
| 分析 | 默认 28 天包括结束日。按频道授权版本、日期、视频、收入选项、条数区分同步缓存。同一日期范围未拉取收入时保留已有收入。Fox 后台默认从 2020-01-01 至当天，最多 200 条，单视频查询不会阻止后台刷新。返回命中和保留旧汇总的情况。找指定诊断视频不再限最近 1000 期 | --days、--video-id、--max-age 0、analytics daily、analytics report --no-write |
| 曝光报表 | 查找任务遍历各页。Fox 后台不创建远端任务。主动 sync-reach 默认复用或创建，回传任务来源 | --job-id、--no-create、--created-after |
| 评论 | 默认每页 25 条，顶层按时间排序。Fox HTTP 接受 pageSize 和顶层 order。回复只针对本频道顶层评论，保留发送确认 | --page-size、--page-token、--order |
| 素材和任务 | 素材默认共享引用，显式分类优先。任务列表默认 50 条，队列保留频道和素材复核 | --channel、--scope、--copy、--category、jobs list --limit、jobs queue |

## 按改动选择回归检查

| 改动范围 | 在对应仓库执行 |
| --- | --- |
| 桥接器默认值或翻译 | `uv run python -m unittest discover -s tests -p 'test_defaults.py'` |
| Fox 内置 wheel 或启动入口 | `bash scripts/check-channel-wheel.sh`，使用临时目录和一次真实 Fox 调用 |
| Fox 挂载说明 | `node test/context-notes.mjs` |
| 频道页面交互 | `node test/browser/channel-assets.mjs` |
| 评论传递与回复状态 | `node test/integration/channel-comments.mjs` |
| 草稿脚本 | `python3 -m unittest discover -s tests -p test_language_drafts.py` |
| 桥接器跨模块修改或发布 | `uv run python -m unittest discover -s tests`，包含真实进程排队和异常退出 |

翻译改动将文件名换成 `test_languages.py`。

新增默认行为时，应在同一改动中列明触发条件、实际值、来源和覆盖方式，并测试省略参数、显式反向值、冲突输入和实际请求体。
