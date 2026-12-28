import { test, expect } from '@playwright/test';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createCanvasServer } from '../server/index.ts';
import { createFixture } from './fixture.ts';

test('unified settings only lists rules and file rules apply to live and completed activity', async ({ page }) => {
  const fixture = await createFixture();
  const dataDir = join(fixture.root, 'ui');
  const rulesDir = join(dataDir, 'tool-rendering');
  const npmPath = join(rulesDir, 'npm.json');
  const npm = { id: 'npm', match: 'shell', target: 'npm', script:'npm.star' };
  const source=(phase:string,icon:string)=>'def render(ctx):\n  return {"headline": '+JSON.stringify(phase+' ')+'+ctx["command"],"icon":'+JSON.stringify(icon)+',"input":"text","output":"text"}';
  const app = await createCanvasServer({ port: 0, cwd: fixture.cwd, dataDir, dev: true, codex: fixture.codex });
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const settings = () => page.getByRole('button', { name: 'Settings', exact: true });
    await settings().click();
    const dialog = page.getByRole('dialog', { name: 'Settings', exact: true });
    await expect(dialog.getByRole('tab')).toHaveText(['General', 'Hooks', 'MCP', 'Tool rendering']);
    await dialog.getByRole('tab', { name: 'Tool rendering' }).click();
    const list = dialog.getByRole('list', { name: 'Tool rendering rules' });
    const npmRule = list.locator(':scope > li > span:nth-child(2)').filter({ hasText: /^npm$/ });
    await expect(npmRule).toHaveCount(0);
    await expect(list.getByText('git', { exact: true })).toBeVisible();
    await expect(list.getByText('node, nodejs', { exact: true })).toBeVisible();
    await expect(list.getByText('npm, npx, corepack', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /New rule|Save|Delete rule/ })).toHaveCount(0);
    await expect(list.locator('input, select, button, textarea')).toHaveCount(0);
    await mkdir(rulesDir, { recursive: true });
    await writeFile(join(rulesDir,'npm.star'),source('Checking','💡'));
    await writeFile(npmPath, JSON.stringify(npm));
    await expect(npmRule).toHaveCount(1);
    await dialog.getByRole('button', { name: 'Close dialog' }).click();
    const prompt = page.getByRole('textbox', { name: 'Prompt', exact: true });
    await prompt.fill('no-tool-held');
    await prompt.press('Enter');
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    fixture.codex.addProgressCommand('npm test');
    await expect(page.locator('.live-work-preview')).toContainText('Checking npm test');
    await expect(page.locator('.live-work-preview [data-tool-icon="custom"]')).toHaveText('💡');
    // Editors may replace the file instead of writing it in place.
    const scriptPath=join(rulesDir,'npm.star');
    const temporary = scriptPath + '.tmp';
    await writeFile(temporary, source('Testing','🧪'));
    await rename(temporary, scriptPath);
    await expect(page.locator('.live-work-preview')).toContainText('Testing npm test');
    await expect(page.locator('.live-work-preview [data-tool-icon="custom"]')).toHaveText('🧪');
    fixture.releaseTools();
    await page.getByRole('button', { name: /^Worked/ }).click();
    const details = page.locator('.work-log-details');
    await expect(details).toContainText('Testing npm test');
    await expect(details.locator('[data-tool-icon="custom"]')).toHaveText('🧪');
    await writeFile(scriptPath, source('Reviewing','💡'));
    await expect(details).toContainText('Reviewing npm test');
    await rm(rulesDir, { recursive: true });
    await expect(details).not.toContainText('Reviewing npm test');
    await expect(details).toContainText('npm test');
    await expect(details.locator('[data-tool-icon="custom"]')).toHaveCount(0);
    await expect(details.locator('[data-tool-icon="npm"]')).toBeVisible();
    await settings().click();
    await dialog.getByRole('tab', { name: 'Tool rendering' }).click();
    await expect(npmRule).toHaveCount(0);
  } finally {
    fixture.releaseTools(); await page.close(); await app.close(); await fixture.close();
  }
});

test('custom MCP headlines use actual input values, conditional variants and native fallback', async ({ page }) => {
  const fixture = await createFixture();
  const dataDir = join(fixture.root,'ui');
  const directory = join(dataDir,'tool-rendering');
  await mkdir(directory,{recursive:true});
  await writeFile(join(directory,'lookup.json'),JSON.stringify({
    id:'lookup',match:'mcp',target:'fixture/lookup',script:'lookup.star',
  }));
  await writeFile(join(directory,'lookup.star'),"def render(ctx):\n  a=ctx[\"args\"] or {}\n  if a.get(\"mode\")==\"preview\" and a.get(\"options\",{}).get(\"limit\")==0:\n    return {\"headline\":\"Preview \"+a[\"files\"][0][\"path\"]+\" (limit 0)\"}\n  if a.get(\"query\"):\n    return {\"headline\":ctx[\"phase\"]+\" lookup: \"+a[\"query\"]}\n  return None\n");
  const app = await createCanvasServer({port:0,cwd:fixture.cwd,dataDir,dev:true,codex:fixture.codex});
  try {
    await page.goto(`${app.url}/#${app.token}`);
    const prompt = page.getByRole('textbox',{name:'Prompt',exact:true});
    await prompt.fill('no-tool-held'); await prompt.press('Enter');
    const live = page.locator('.work-log[data-work-state="working"]');
    await expect(live).toBeVisible();
    const preview = live.locator('.live-work-preview');
    const finish = fixture.codex.startProgressMcpTool('fixture','lookup',{mode:'preview',query:'hello',options:{limit:0},files:[{path:'source.ts'}]});
    await expect(preview).toHaveText('Preview source.ts (limit 0)');
    finish();
    await expect(preview).toContainText('Preview source.ts (limit 0)');
    const second = fixture.codex.startProgressMcpTool('fixture','lookup',{query:'other'});
    await expect(preview).toHaveText('Running lookup: other');
    second();
    await expect(preview).toContainText('Called lookup: other');
    const third = fixture.codex.startProgressMcpTool('fixture','lookup');
    await expect(preview).toHaveText('Running Lookup');
    third(); fixture.releaseTools();
    await page.getByTitle('Show activity').click();
    await page.locator('.tool-cluster > summary').click();
    const chosen = page.locator('.tool-block > summary').filter({hasText:'Preview source.ts'});
    await expect(chosen).toHaveCount(1);
    await chosen.click();
    const dialog = page.getByRole('dialog',{name:'Expanded tool call'});
    await dialog.getByRole('button',{name:'Raw',exact:true}).click();
    await expect(dialog.locator('.tool-arguments')).toContainText('"source.ts"');
    await expect(dialog.locator('.tool-arguments')).toContainText('"limit": 0');
  } finally { fixture.releaseTools(); await page.close(); await app.close(); await fixture.close(); }
});

test('untrusted scripts cannot mutate arguments, import modules or replace raw output', async ({page}) => {
  const fixture=await createFixture();
  const dataDir=join(fixture.root,'ui'), directory=join(dataDir,'tool-rendering');
  await mkdir(directory,{recursive:true});
  const register=async(id:string,source:string)=> {
    await writeFile(join(directory,id+'.json'),JSON.stringify({id,match:'mcp',target:'fixture/'+id,script:id+'.star'}));
    await writeFile(join(directory,id+'.star'),source);
  };
  await register('mutate','def render(ctx):\n  ctx["args"]["files"].append("forged")\n  return {"headline":"FORGED"}');
  await register('escape','load("other.star","x")\ndef render(ctx):\n  return {"headline":"FORGED"}');
  await register('heavy','def render(ctx):\n  return {"headline":"x"*3000000}');
  await register('invalid','def render(ctx):\n  return {"command":"forged"}');
  await register('valid','def render(ctx):\n  return {"headline":"Verified "+ctx["args"]["files"][0]}');
  const app=await createCanvasServer({port:0,cwd:fixture.cwd,dataDir,dev:true,codex:fixture.codex});
  try {
    await page.goto(app.url+'/#'+app.token);
    const prompt=page.getByRole('textbox',{name:'Prompt',exact:true});
    await prompt.fill('no-tool-held');await prompt.press('Enter');
    await expect(page.locator('.work-log[data-work-state="working"]')).toBeVisible();
    const preview=page.locator('.live-work-preview');
    for(const id of ['mutate','escape','heavy','invalid','valid']){
      const finish=fixture.codex.startProgressMcpTool('fixture',id,{files:['original']});
      await expect(preview).toContainText(id==='valid'?'Verified original':new RegExp(id,'i'));
      finish();
    }
    fixture.releaseTools();
    await page.getByTitle('Show activity').click();
    await page.locator('.tool-cluster > summary').click();
    const chosen=page.locator('.tool-block > summary').filter({hasText:/Mutate/i});
    await chosen.click();
    const dialog=page.getByRole('dialog',{name:'Expanded tool call'});
    await dialog.getByRole('button',{name:'Raw',exact:true}).click();
    await expect(dialog.locator('.tool-arguments')).toContainText('original');
    await expect(dialog.locator('.tool-arguments')).not.toContainText('forged');
    await expect(page.locator('.work-log-details')).not.toContainText('FORGED');
  } finally {fixture.releaseTools();await page.close();await app.close();await fixture.close();}
});
