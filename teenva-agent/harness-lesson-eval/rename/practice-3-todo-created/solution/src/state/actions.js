export const added = text => ({ type: 'todo/created', text });
export const toggled = index => ({ type: 'todo/toggled', index });
export const cleared = () => ({ type: 'todo/cleared' });
