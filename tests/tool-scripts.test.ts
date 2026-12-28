import test from 'node:test';
import assert from 'node:assert/strict';
import { selectToolScript, validateToolScriptRegistrations, validateToolScriptPresentation } from '../tool-scripts.ts';

test('manifest must register an exact identity and mandatory relative Starlark script',()=>{
  const reg = { id:'git', match:'shell', targets:['git','git-alt'], script:'scripts/git.star' };
  const [custom] = validateToolScriptRegistrations([reg]);
  assert.equal(selectToolScript([custom],[],'shell','GIT.exe'),custom);
  assert.equal(selectToolScript([custom],[],'native','git'),undefined);
  assert.equal(selectToolScript([custom],[],'shell','git-alt'),custom);
  const [builtin] = validateToolScriptRegistrations([{...reg,id:'builtin',targets:['git']}]);
  assert.equal(selectToolScript([custom],[builtin],'shell','git'),custom);
  for (const row of [{...reg,script:'../git.star'},{...reg,script:'git.py'},{...reg,targets:['g*']},{...reg,headline:'legacy'},{...reg,script:undefined},{...reg,targets:['git','GIT.exe']}]) assert.throws(()=>validateToolScriptRegistrations([row]));
});
test('presentation return values are strictly validated',()=>{
  assert.equal(validateToolScriptPresentation({headline:'Ran Git',icon:'git',output:'git-status'})?.icon,'git');
  for(const invalid of [{command:'rm file'},{headline:'x\n'}, {icon:'../../secret.png'}, {output:'unknown'},{args:{}}]) assert.throws(()=>validateToolScriptPresentation(invalid));
});
test('tool registrations accept more than 16 declared icon assets while validating every asset',()=>{
  const icons = Object.fromEntries(Array.from({length: 20}, (_, i) => ['icon-' + i, 'icons/icon-' + i + '.svg']));
  const reg = { id:'many-icons', match:'shell', target:'example', script:'example.star', icons };
  assert.deepEqual(validateToolScriptRegistrations([reg])[0].icons, icons);
  for (const invalid of [{...icons, 'invalid key':'icons/extra.svg'}, {...icons, extra:'https://example.com/icon.svg'}]) {
    assert.throws(()=>validateToolScriptRegistrations([{...reg,icons:invalid}]), /Invalid icon assets/);
  }
});
