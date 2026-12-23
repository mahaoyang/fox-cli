// Speed belongs to one session. New sessions always start at standard speed;
// faster tiers cost more, so they are never copied from templates or CLI config.
export const STANDARD_SPEED = 'standard';
const speedNames = { priority: '快速', fast: '快速', ultrafast: '极速' };
// The status bar has room for one character; menus and tooltips use the full name.
const shortNames = { 正常: '正', 快速: '快', 极速: '极' };
export const speedShortName = name => shortNames[name] || name;
export const speedOption = options => (options || []).find(option => option.id === 'speed');

// `tiers` are the faster choices the CLI advertises for the current model.
export function speedOptions(tiers, current) {
  const faster = (tiers || []).filter(tier => tier?.id && tier.id !== 'default' && tier.id !== STANDARD_SPEED);
  if (!faster.length) return [];
  return [{
    id: 'speed', name: '速度', type: 'select',
    currentValue: faster.some(tier => tier.id === current) ? current : STANDARD_SPEED,
    options: [
      { value: STANDARD_SPEED, name: '正常', isDefault: true, description: '标准速度与用量' },
      ...faster.map(tier => ({ value: tier.id, name: speedNames[tier.id] || tier.name || tier.id, description: tier.description || '' })),
    ],
  }];
}
