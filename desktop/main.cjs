const {app, BrowserWindow} = require('electron');
const {fork} = require('node:child_process');
const {join, resolve} = require('node:path');

const root = resolve(__dirname, '..');
let server;
let mainWindow;
let quitting = false;

app.setName('Autoclip');

async function openEditor() {
  const origin = await new Promise((accept, reject) => {
    const entry = join(root, 'src/server/index.ts');
    server = fork(entry, {
      cwd: root,
      execPath: process.env.npm_node_execpath || 'node',
      execArgv: ['--import', 'tsx'],
      env: {...process.env, AUTOCLIP_PORT: process.env.AUTOCLIP_PORT ?? '0'},
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    server.once('error', reject);
    server.once('message', ({origin: address}) => accept(address));
    server.once('exit', code => {
      if (quitting) return;
      if (mainWindow) {
        console.error('The local editor service stopped.');
        app.exit(code || 1);
      } else {
        reject(new Error('The local editor service could not start.'));
      }
    });
  });
  mainWindow = new BrowserWindow({
    title: 'Autoclip',
    width: 1280,
    height: 850,
    backgroundColor: '#202026',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  const contents = mainWindow.webContents;
  const guardNavigation = event => {
    if (new URL(event.url).origin !== origin) event.preventDefault();
  };
  contents.on('will-frame-navigate', guardNavigation);
  contents.on('will-redirect', guardNavigation);
  contents.setWindowOpenHandler(() => ({action: 'deny'}));
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  await mainWindow.loadURL(origin);
}

app.whenReady().then(openEditor).catch(error => {
  console.error(error);
  app.exit(1);
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  quitting = true;
  server?.kill();
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.quit());
