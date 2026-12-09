import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acceptBridgeMessage,
  sendIframeResize,
  sendPluginOpen,
  themeStylesheetHref,
} from '../.test-build/core/bridgeClient.js';

test('acceptBridgeMessage rejects wrong origin, source, version, and plugin name', () => {
  const parent = {};
  const payload = { schemaVersion: 'rh.plugin.bridge/1', sessions: [] };
  const valid = {
    origin: 'https://host.example',
    source: parent,
    data: { type: 'relayhall-plugin-data', version: 1, plugin: 'relayhall-orb', payload },
  };
  assert.deepEqual(acceptBridgeMessage(valid, 'https://host.example', parent), payload);
  assert.equal(acceptBridgeMessage({ ...valid, origin: 'https://evil.example' }, 'https://host.example', parent), null);
  assert.equal(acceptBridgeMessage({ ...valid, source: {} }, 'https://host.example', parent), null);
  assert.equal(acceptBridgeMessage({ ...valid, data: { ...valid.data, version: 2 } }, 'https://host.example', parent), null);
  assert.equal(acceptBridgeMessage({ ...valid, data: { ...valid.data, plugin: 'other' } }, 'https://host.example', parent), null);
});

test('sendPluginOpen posts exact v1 open message for sessions and stats', () => {
  const sent = [];
  const fakeWin = {
    location: { origin: 'https://host.example' },
    parent: { postMessage: (msg, origin) => sent.push({ msg, origin }) },
  };
  sendPluginOpen(fakeWin, 'sessions');
  sendPluginOpen(fakeWin, 'stats');
  assert.deepEqual(sent, [
    { msg: { type: 'relayhall-plugin-open', version: 1, target: 'sessions' }, origin: 'https://host.example' },
    { msg: { type: 'relayhall-plugin-open', version: 1, target: 'stats' }, origin: 'https://host.example' },
  ]);
});

test('sendIframeResize posts height message to same-origin parent and clamps minimum', () => {
  const sent = [];
  const fakeWin = {
    location: { origin: 'https://host.example' },
    parent: { postMessage: (msg, origin) => sent.push({ msg, origin }) },
  };
  sendIframeResize(fakeWin, 224);
  sendIframeResize(fakeWin, 40);
  assert.deepEqual(sent, [
    { msg: { type: 'iframeResize', height: 224 }, origin: 'https://host.example' },
    { msg: { type: 'iframeResize', height: 88 }, origin: 'https://host.example' },
  ]);
});

test('themeStylesheetHref resolves built-in themes and drops hostile values', () => {
  assert.equal(themeStylesheetHref('/api/plugins/relayhall-orb/widget', 'relay-dark'), '/api/plugins/theme.css?theme=relay-dark');
  assert.equal(themeStylesheetHref('/api/plugins/relayhall-orb/widget', 'relay-light'), '/api/plugins/theme.css?theme=relay-light');
  assert.equal(themeStylesheetHref('/api/plugins/relayhall-orb/widget', 'high-contrast'), '/api/plugins/theme.css?theme=high-contrast');
  assert.equal(themeStylesheetHref('/api/plugins/relayhall-orb/widget', 'evil"injected'), '/api/plugins/theme.css');
});
