import { createReducer } from './create-reducer.js';

export const todos = createReducer('todo', [], {
	created: (state, { text }) => [...state, { text, done: false }],
	toggled: (state, { index }) => state.map((todo, i) => (i === index ? { ...todo, done: !todo.done } : todo)),
	cleared: state => state.filter(todo => !todo.done),
});
