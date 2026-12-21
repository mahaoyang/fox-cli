export function composerDraft(work) {
  return {
    draft: typeof work?.draft === 'string' ? work.draft : '',
    annotations: Array.isArray(work?.annotations) ? work.annotations : [],
  };
}

export function applyComposerDraft(entry, draft) {
  const previous = entry.workState;
  const current = composerDraft(previous);
  if (Object.entries(draft).every(([key, value]) =>
    current[key] === value || JSON.stringify(current[key]) === JSON.stringify(value))) return false;
  entry.workState = { ...previous, ...draft, revision: (previous?.revision || 0) + 1 };
  return true;
}

export function* linkedSessionMembers(conversations, group) {
  if (!group) return;
  for (const [profileId, entries] of conversations) {
    for (const entry of entries.values()) {
      if (entry.handoffGroup === group) yield [profileId, entry];
    }
  }
}

export function migrateLinkedSessions(conversations) {
  const groups = new Map();
  for (const entries of conversations.values()) {
    for (const entry of entries.values()) {
      if (!entry.handoffGroup) continue;
      const members = groups.get(entry.handoffGroup) || [];
      members.push(entry);
      groups.set(entry.handoffGroup, members);
    }
  }
  let changed = false;
  for (const members of groups.values()) {
    // Keep distinct pre-upgrade drafts, starting with the visible branch.
    members.sort((a, b) => Number(a.handoffBackground === true) - Number(b.handoffBackground === true));
    const title = members.find(entry => entry.title?.trim())?.title;
    const drafts = new Set();
    const annotations = new Map();
    for (const entry of members) {
      if (title && entry.title !== title) {
        entry.title = title;
        changed = true;
      }
      const work = composerDraft(entry.workState);
      if (work.draft) drafts.add(work.draft);
      for (const annotation of work.annotations) {
        if (annotation?.id && !annotations.has(annotation.id)) annotations.set(annotation.id, annotation);
      }
    }
    const draft = { draft: [...drafts].join('\n\n'), annotations: [...annotations.values()] };
    for (const entry of members) if (applyComposerDraft(entry, draft)) changed = true;
  }
  return changed;
}
