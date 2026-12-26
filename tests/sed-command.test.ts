import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sedPrintOperands } from '../src/sed-command.ts';

test('sed print addresses use a shared complete grammar for reads and stdin filters', () => {
  for (const script of [
    'p', 'P', '3p', '3,12p', '$p', '1,$p', '$!p',
    '/### Access your submission source/,/### Run the website/p',
    '5,/END/p', '/BEGIN/,10p', '/BEGIN/,$p', '/BEGIN/,+4p',
    '0,/first/p', '2~3p', '/START/!p', '/case/Ip',
    String.raw`/a\/b/,/c[0-9]/p`, '/[/]/p', '/[[:alpha:]/]/p',
    String.raw`\%a/b%,\%c/d%p`, '/a;b/,/c#d/p', '1p; /x/p', '1p\n2,3p',
  ]) {
    assert.deepEqual(sedPrintOperands(['-n', script, 'README.md']), ['README.md'], script);
    assert.deepEqual(sedPrintOperands(['-n', script]), [], script);
  }
  for (const args of [
    ['--quiet', '-E', '-e', '/a/,/b/p', 'README.md'],
    ['-En', '-e', '/a/p', '-e', '1,$p', 'README.md'],
    ['-ne', '/a/p', 'README.md'],
    ['-ne/a/p', 'README.md'],
    ['--silent', '--expression=/a/p', '--', 'README.md'],
    ['-e', '/a/p', '-n', 'README.md'],
  ]) {
    const operands = sedPrintOperands(args);
    assert.ok(operands);
    assert.deepEqual(operands.filter(x=>x!=='--'), ['README.md']);
  }
});

test('unknown programs, substitutions, side effects and incomplete addresses do not masquerade as read commands', () => {
  for (const args of [
    ['-i', '-n', '1p', 'file'], ['-ni', 'p', 'file'],
    ['-n', '-f', 'script.sed', 'file'], ['p', 'file'],
    ['-n', '1w out', 'file'], ['-n', '/start/,/end/w out', 'file'],
    ['-n', '1p; e touch other', 'file'], ['-n', '/a/p;w other', 'file'],
    ['-n', '/a/p; s/a/b/p', 'file'], ['-n', '/a/p;{p}', 'file'],
    ['-n', '-e', '/a/p', '-e', '1w out', 'file'],
    ['-n', '/unterminated', 'file'], ['-n', '/x/,p', 'file'],
    ['-n', '/a/p extra', 'file'], ['-n', '1p2p', 'file'], ['-n', '', 'file'],
  ]) assert.equal(sedPrintOperands(args), undefined, JSON.stringify(args));
});
