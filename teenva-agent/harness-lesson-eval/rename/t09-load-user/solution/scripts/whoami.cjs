module.exports = async function whoami(transport, id) {
	const { createClient } = await import('../src/api/create.js');
	return createClient(transport).loadUser(id).name;
};
