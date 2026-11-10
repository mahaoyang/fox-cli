import { LIVE_PROTOCOL as protocol } from '../../../shared/contracts/live.js';

export function liveContext(directory) {
  return `Fox 实时框图协议 ${protocol}。本会话信箱：${directory}。先读取 connection.json 和 snapshot.json。按用户选择的规划或分析模式，用 flow.replace 建立含目标、plan.acceptance 和 checks 的框图，新任务或独立分析用 flow.replace 替换旧图，仅继续同一任务时用 node.update / flow.patch 更新，请求写入 requests/<requestId>.json（临时文件原子重命名），响应见 responses/<requestId>.json；所有请求包含 protocol、唯一 requestId、type、payload；图修改携带最新 baseRevision。flow.replace payload={graph}; flow.patch payload={nodes,removeNodeIds,edges,reason}；node.update payload={nodeId,update}；check.update payload={nodeId,checks:[{id,title,status:pending|passed|failed|unverified,evidence}]}。watch.create payload={watchId,nodeId,source:{kind:json-file|file-exists,path:绝对路径}}；JSON 状态文件={status:running|done|error|waiting,progress:0到100,message,artifacts:[]}。watch.stop payload={watchId}。工具调用间隙读取 snapshot.json 中未处理 events；用户调整必须应用后再用 events.ack payload={throughSeq} 确认处理。未知投递不能重复执行。文件存在不等于任务完成。调整运行中的任务需实际应用；保留产物和修改原因。框图状态 pending/running/done/error/waiting/skipped/cancelled。`;
}

export function storybookLiveContext(directory) {
  return `Fox 实时故事书协议 ${protocol}。本会话信箱：${directory}。先读取 connection.json 和 snapshot.json，故事书在 snapshot.storybook，与 graph 框图独立。每完成一批分镜或关键帧，通过 storybook.replace 提交完整故事书，而不是等待最终回答。请求写入 requests/<requestId>.json，使用临时文件原子重命名，响应见 responses/<requestId>.json。请求格式 {protocol:"${protocol}",requestId:"唯一ID",type:"storybook.replace",baseRevision:最新snapshot.revision,payload:{graph:{title,shots:[...]}}}。冲突时重新读取快照后再提交，检查响应 ok。保留分镜及关键帧 ID；每次提交完整已知内容，不输出增量补丁，不使用 flow.replace 或 node.update。只整理文本和已存在图片，不生成图片，不创建监控。完成后停止更新，最终仍输出完整 fox-storybook JSON 围栏用于历史恢复。`;
}
