// String lengths use the same UTF-16 units as the composer. HTTP limits count UTF-8 bytes.
export const WORK_TEXT_LIMIT = 200_000;
export const QUEUE_LIMIT = 500;
export const WORK_BODY_BYTES = 4_000_000;

export function workLimitError(value) {
  if (value.draft?.length > WORK_TEXT_LIMIT || value.annotationSubmission?.body?.length > WORK_TEXT_LIMIT)
    return '草稿超过 20 万字符，请缩短后保存';
  if (value.queue?.length > QUEUE_LIMIT) return '队列最多保存 500 条，请先移除部分消息';
  if (value.queue?.some(entry => entry.text.length > WORK_TEXT_LIMIT)) return '队列消息超过 20 万字符，请分批发送';
}
