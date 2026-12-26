const presets = {
	development: {
		log: { level: 'debug' },
	},
	production: {
		server: { host: '0.0.0.0' },
		log: { pretty: false },
		tls: { minVersion: '1.2', redirect: true },
	},
};

export function presetFor(environment) {
	const preset = presets[environment];
	if (!preset) {
		throw new Error(`unknown environment: ${environment}`);
	}
	return preset;
}
