import { createReducer } from './create-reducer.js';

const count = name => state => ({ ...state, [name]: (state[name] ?? 0) + 1 });
const COUNTED = ['created', 'cleared'];

export const activity = createReducer('todo', {}, Object.fromEntries(COUNTED.map(name => [name, count(name)])));
