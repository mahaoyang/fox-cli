// Messages the user sent back to back read as one: later ones join the first, one per line.
// Presentation only; stored messages stay separate. `hidden` marks messages that are not shown,
// so they do not split a run.
export function joinUserRuns(messages, start = 0, hidden = () => false) {
  const joined = new Map(), followers = new Map(), members = new Map();
  let first = -1;
  for (let index = start; index < messages.length; index++) {
    const message = messages[index];
    if (hidden(message)) continue;
    if (message.role !== 'user') { first = -1; continue; }
    if (first < 0) { first = index; continue; }
    joined.set(first, { ...messages[first], text: `${joined.get(first)?.text ?? messages[first].text}\n${message.text}` });
    followers.set(index, first);
    members.set(first, [...members.get(first) ?? [], index]);
  }
  return { joined, followers, members };
}
