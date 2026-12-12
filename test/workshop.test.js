// Steam Workshop downloads without Steam (SteamCMD), and Windows shortcuts: the parts that need no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseWorkshopOutput, isValveSignature, workshopDetails, steamCmdWorkshop, workshopDate } = require('../dist/install/steamcmd.js');
const { windowsCommandLine } = require('../dist/install/shortcut.js');

test('SteamCMD output: success, a refused item, no connection, and silence', () => {
  // Real output: the next message can follow on the same line as the last one.
  const real = [
    'Connecting anonymously to Steam Public...OK',
    'Waiting for user info...OK',
    'Downloading item 1605060445 ...',
    'Success. Downloaded item 1605060445 to "C:\\x\\steamapps\\workshop\\content\\646570\\1605060445" (10252951 bytes) Downloading item 1605833019 ...',
    'Success. Downloaded item 1605833019 to "C:\\x\\steamapps\\workshop\\content\\646570\\1605833019" (7659408 bytes) Unloading Steam API...OK',
  ].join('\r\n');
  assert.deepEqual(parseWorkshopOutput(real, '1605060445'), { ok: true });
  assert.deepEqual(parseWorkshopOutput(real, '1605833019'), { ok: true });
  assert.deepEqual(parseWorkshopOutput(real, '160506044'), { ok: false }, 'a shorter id is not the same item');
  assert.deepEqual(parseWorkshopOutput('Downloading item 42 ...ERROR! Download item 42 failed (Access Denied).', '42'), { ok: false, reason: 'Access Denied' });
  assert.deepEqual(parseWorkshopOutput('Connecting anonymously to Steam Public...FAILED (No Connection)', '42'), { ok: false, reason: 'No Connection' });
  assert.deepEqual(parseWorkshopOutput('Steam>Update complete, launching...', '42'), { ok: false }, 'nothing said about the item');
  assert.deepEqual(parseWorkshopOutput('anything', '4.2'), { ok: false });
});

test('only a valid signature from Valve counts', () => {
  assert.equal(isValveSignature('Valid|CN=Valve Corp., O=Valve Corp., L=Bellevue, S=Washington, C=US\r\n'), true);
  // The 2013 steamcmd.exe in Valve's download, before it updates itself.
  assert.equal(isValveSignature('Valid|CN=Valve, OU=Digital ID Class 3 - Microsoft Software Validation v2, O=Valve, S=Washington, C=US'), true);
  assert.equal(isValveSignature('Valid|CN=Valve, O=Valve, S=Somewhere, C=XX'), false);
  assert.equal(isValveSignature('NotSigned|'), false);
  assert.equal(isValveSignature('HashMismatch|CN=Valve Corp., O=Valve Corp., L=Bellevue, S=Washington, C=US'), false);
  assert.equal(isValveSignature('Valid|CN=Valve Corp. Evil, O=Someone Else'), false);
  assert.equal(isValveSignature(''), false);
});

test("Steam's public details: one request for many items, unknown items left out", async () => {
  let sent;
  const fetchFn = async (url, init) => {
    sent = { url, method: init.method, body: String(init.body) };
    return new Response(JSON.stringify({
      response: {
        publishedfiledetails: [
          { result: 1, publishedfileid: '1605060445', consumer_app_id: 646570, title: ' ModTheSpire ', file_size: '10252951', time_updated: 1674580000 },
          { result: 9, publishedfileid: '999' },
          { result: 1, publishedfileid: '5', consumer_app_id: 646570, title: '', file_size: 1, time_updated: 1 },
        ],
      },
    }), { status: 200 });
  };
  const found = await workshopDetails(fetchFn, ['1605060445', '999', '5', '1605060445', 'not-a-number']);
  assert.equal(sent.method, 'POST');
  assert.match(sent.url, /ISteamRemoteStorage\/GetPublishedFileDetails/);
  assert.equal(new URLSearchParams(sent.body).get('itemcount'), '3', 'duplicates and junk are not sent');
  assert.deepEqual(found.get('1605060445'), { itemId: '1605060445', appId: '646570', title: 'ModTheSpire', size: 10252951, updated: 1674580000 });
  assert.equal(found.has('999'), false);
  assert.equal(found.get('5').title, 'Workshop item 5');
  assert.equal(workshopDate(1674580000), '2023-01-24');
  await assert.rejects(workshopDetails(async () => new Response('busy', { status: 503 }), ['1']), /503/);
});

test('SteamCMD is never started for ids that are not numbers', async () => {
  const ws = steamCmdWorkshop(require('node:os').tmpdir(), async () => assert.fail('nothing should be downloaded'));
  await assert.rejects(ws.download('646570', '1 +quit'), /are numbers/);
  await assert.rejects(ws.download('app', '1'), /are numbers/);
});

test('shortcut arguments are quoted so the program reads back exactly the same ones', () => {
  assert.equal(windowsCommandLine(['-jar', 'ModTheSpire.jar']), '-jar ModTheSpire.jar');
  assert.equal(windowsCommandLine(['-jar', 'C:\\Games\\gog copy\\ModTheSpire.jar']), '-jar "C:\\Games\\gog copy\\ModTheSpire.jar"');
  assert.equal(windowsCommandLine(['']), '""');
  assert.equal(windowsCommandLine(['say "hi"']), '"say \\"hi\\""');
  assert.equal(windowsCommandLine(['C:\\a b\\']), '"C:\\a b\\\\"', 'a trailing backslash would otherwise escape the closing quote');
  assert.equal(windowsCommandLine(['a\\"b c']), '"a\\\\\\"b c"');
});
