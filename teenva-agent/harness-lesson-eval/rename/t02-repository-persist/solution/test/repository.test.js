import test from 'node:test';
import assert from 'node:assert/strict';
import { OrderRepository } from '../src/data/order-repository.js';
import { signUp } from '../src/services/signup.js';
import { UserRepository } from '../src/data/user-repository.js';

test('stores and loads an order', () => {
	const orders = new OrderRepository(new Map());
	orders.persist({ id: 1, total: 5 });
	assert.deepEqual(orders.load(1), { id: 1, total: 5 });
});

test('signs up a user', () => {
	const users = new UserRepository(new Map());
	signUp(users, { id: 'a', email: 'a@example.com' });
	assert.equal(users.load('a').active, true);
});
