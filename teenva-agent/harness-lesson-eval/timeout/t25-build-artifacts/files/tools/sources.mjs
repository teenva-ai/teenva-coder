const SOURCES = {
  internal: 'https://registry.build.corp.lan/artifacts',
  mirror: 'https://mirror.opensource.example/dist',
};

export function artifactUrl(source, name, version) {
  if (!SOURCES[source]) throw new Error(`unknown source ${source}`);
  return new URL(`${SOURCES[source]}/${name}/${version}.tgz`);
}
