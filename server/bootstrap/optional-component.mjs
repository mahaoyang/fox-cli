export function componentEnabled(id) {
  return !(process.env.FOX_DISABLED_COMPONENTS || '').split(',').map(value => value.trim()).includes(id);
}

export async function loadOptionalComponent(id, initialize) {
  if (!componentEnabled(id)) return;
  try {
    return await initialize();
  } catch (error) {
    console.error(`组件 ${id} 初始化失败：`, error);
  }
}
