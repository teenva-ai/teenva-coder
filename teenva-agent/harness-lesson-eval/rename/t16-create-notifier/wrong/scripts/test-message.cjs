module.exports = async function testMessage(to) {
	const services = await import('../src/services/factories.js');
	const channel = services.createNotifier({ clock: { now: () => 'now' } });
	channel.send(to, 'test');
	return channel.sent;
};
