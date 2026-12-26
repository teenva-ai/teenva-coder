import test from 'node:test';
import assert from 'node:assert/strict';
import { addPoints, createClub, join, members, startWeek } from '../src/club.js';
import { allTimeBoard, weeklyBoard } from '../src/boards.js';
import { medalOf, renderBoard } from '../src/render.js';

function sampleClub() {
	const club = createClub();
	['Cy', 'Ann', 'Bob'].forEach(name => join(club, name));
	addPoints(club, 'Bob', 90);
	addPoints(club, 'Cy', 50);
	startWeek(club);
	addPoints(club, 'Ann', 30);
	addPoints(club, 'Bob', 20);
	addPoints(club, 'Cy', 10);
	return club;
}

test('the weekly board', () => {
	assert.equal(renderBoard(weeklyBoard(sampleClub())), '1 Ann, 2 Bob, 3 Cy');
});

test('the all-time board', () => {
	assert.equal(renderBoard(allTimeBoard(sampleClub())), '1 Bob, 2 Cy, 3 Ann');
});

test('equal points share a rank and a medal', () => {
	const club = sampleClub();
	addPoints(club, 'Cy', 10);
	const board = weeklyBoard(club);
	assert.equal(medalOf(board, 'Cy'), 'silver');
	assert.equal(medalOf(board, 'Bob'), 'silver');
});

test('a board stays as it was', () => {
	const club = sampleClub();
	const week = weeklyBoard(club);
	allTimeBoard(club);
	assert.equal(renderBoard(week), '1 Ann, 2 Bob, 3 Cy');
});

test('members are listed in joining order', () => {
	assert.deepEqual(members(sampleClub()), ['Cy', 'Ann', 'Bob']);
});
