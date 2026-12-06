// An empty Monaco for the bundle: no view of otel-sink-ui uses a code editor (scripts/bundle.mjs).
const None = () => null;
export default None;
export const Editor = None;
export const DiffEditor = None;
export const loader = { config() {}, init: () => Promise.resolve({}) };
export const editor = {};
export const languages = {};
export const Uri = {};
export const KeyCode = {};
export const KeyMod = {};
