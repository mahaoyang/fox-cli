import { ApplicationError } from '../../shared/contracts/errors.js';

export const tagActions = ['tags', 'tagCreate', 'tagAdd', 'tagRemove', 'tagRename', 'tagMerge', 'tagDelete'];
export const managesTag = action => ['tagRename', 'tagMerge', 'tagDelete'].includes(action);

function tagName(value, tags, except) {
  const name = typeof value === 'string' ? value.trim() : '';
  if (!name || name.length > 32 || /[\p{Cc}\u2028\u2029]/u.test(name)) {
    throw new ApplicationError('标签名需为 1–32 个字符且不能换行', { status: 400 });
  }
  const key = text => text.normalize('NFKC').toLowerCase();
  if (tags.some(tag => tag.id !== except && key(tag.name) === key(name))) throw new ApplicationError('已有同名标签，请选择已有标签或使用合并');
  return name;
}

// Never replace a user's entire selection with a possibly stale client snapshot.
export function planTags({ tags, revision }, input, newId) {
  const { action, targetId } = input;
  if (!tagActions.includes(action) || action === 'tags') throw new ApplicationError('未知标签操作', { status: 400 });
  if (managesTag(action) && input.revision !== revision) throw new ApplicationError('标签已变化，请刷新后重试');
  const create = action === 'tagCreate';
  const id = create ? newId() : input.tagId;
  if (!create && !tags.some(tag => tag.id === id)) throw new ApplicationError('标签不存在，请刷新');
  let next = tags;
  if (create) next = [...tags, { id, name: tagName(input.text, tags) }];
  if (action === 'tagRename') {
    const name = tagName(input.text, tags, id);
    next = tags.map(tag => tag.id === id ? { id, name } : tag);
  }
  const merge = action === 'tagMerge';
  if (merge && (id === targetId || !tags.some(tag => tag.id === targetId))) throw new ApplicationError('请选择不同的目标标签');
  if (merge || action === 'tagDelete') next = tags.filter(tag => tag.id !== id);
  function apply(ids = []) {
    if (action === 'tagAdd' || create) return ids.includes(id) ? ids : [...ids, id];
    if (!ids.includes(id) || action === 'tagRename') return ids;
    return merge ? [...new Set(ids.map(value => value === id ? targetId : value))] : ids.filter(value => value !== id);
  }
  return { id, tags: next, apply };
}
