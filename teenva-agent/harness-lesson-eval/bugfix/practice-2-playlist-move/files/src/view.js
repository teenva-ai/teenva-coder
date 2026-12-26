export function renderPlaylist(playlist) {
	let marked = false;
	return playlist.songs.map((song, index) => {
		const active = !marked && song === playlist.playing;
		marked ||= active;
		return `${active ? '>' : ' '} ${index + 1}. ${song}`;
	});
}
