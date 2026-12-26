import test from 'node:test';
import assert from 'node:assert/strict';
import { Playlist } from '../src/playlist.js';
import { renderPlaylist } from '../src/view.js';

function playing(index) {
	const playlist = new Playlist(['a', 'b', 'c', 'd']);
	playlist.play(index);
	return playlist;
}

test('next goes round', () => {
	const playlist = playing(3);
	playlist.next();
	assert.equal(playlist.playing, 'a');
});

test('insert keeps the song', () => {
	const playlist = playing(1);
	playlist.insert(0, 'x');
	assert.equal(playlist.playing, 'b');
	assert.deepEqual(renderPlaylist(playlist), ['  1. x', '  2. a', '> 3. b', '  4. c', '  5. d']);
});

test('moving songs in front of the current one', () => {
	const playlist = playing(3);
	playlist.move(0, 1);
	assert.deepEqual(playlist.songs, ['b', 'a', 'c', 'd']);
	assert.equal(playlist.playing, 'd');
});

test('a wrong position', () => {
	assert.throws(() => playing(0).move(0, 4), RangeError);
});
