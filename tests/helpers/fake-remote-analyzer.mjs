// The worker at the far end of an SSH connection (tests/unit/remote-analyzer.test.js):
// reads a request, then the audio that follows it, and answers with what it was
// sent. FAKE_REMOTE: ok (default) | refuse (cannot connect) | drop (the
// connection goes after the audio) | fail (the analysis does).
const mode = process.env.FAKE_REMOTE || 'ok';
if (mode === 'refuse') { process.stderr.write('ssh: connect to host: Connection refused\n'); process.exit(255); }
let buffer = Buffer.alloc(0);
process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const nl = buffer.indexOf(10);
    if (nl < 0) return;
    const request = JSON.parse(buffer.subarray(0, nl).toString());
    const bytes = request.bytes || 0;
    if (buffer.length < nl + 1 + bytes) return;
    const audio = buffer.subarray(nl + 1, nl + 1 + bytes).toString('latin1');
    buffer = buffer.subarray(nl + 1 + bytes);
    if (mode === 'drop') process.exit(255);
    const answer = mode === 'fail' ? { error: 'no such model' } : { result: { where: 'remote', source: request.source, audio } };
    process.stdout.write(`${JSON.stringify({ id: request.id, ...answer })}\n`);
  }
});
