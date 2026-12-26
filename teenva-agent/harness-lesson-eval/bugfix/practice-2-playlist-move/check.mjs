import assert from 'node:assert/strict';
import { Playlist } from './src/playlist.js';

const songs = ['a', 'b', 'c', 'd'];
for (let current = 0; current < 4; current++) {
	for (let from = 0; from < 4; from++) {
		for (let to = 0; to < 4; to++) {
			const playlist = new Playlist(songs);
			playlist.play(current);
			playlist.move(from, to);
			assert.equal(playlist.playing, songs[current], `playing ${current}, move ${from} to ${to}`);
			assert.equal(playlist.songs[to], songs[from]);
			playlist.next();
			assert.equal(playlist.playing, playlist.songs[(playlist.songs.indexOf(songs[current]) + 1) % 4]);
		}
	}
}
