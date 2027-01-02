/** The only door between the page and the system. */
import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { AppEvent, Bridge } from '../shared/bridge'

const PORT = 'data-port'

ipcRenderer.on(PORT, (event) => window.postMessage(PORT, '*', event.ports))

const bridge: Bridge = {
  platform: process.platform,
  testing: process.argv.includes('--window-testing'),
  ready: () => ipcRenderer.invoke('ready'),
  request: (method, params) => ipcRenderer.invoke('request', method, params),
  onEvent(listener) {
    const forward = (_: unknown, event: AppEvent) => listener(event)
    ipcRenderer.on('app-event', forward)
    return () => ipcRenderer.removeListener('app-event', forward)
  },
  window: (action) => ipcRenderer.send('window', action),
  closeAnswer: (answer) => ipcRenderer.send('close-answer', answer),
  setUnsaved: (unsaved) => ipcRenderer.send('unsaved', unsaved),
  chooseFolder: () => ipcRenderer.invoke('choose-folder'),
  filePath: (file) => webUtils.getPathForFile(file),
  readClipboard: () => ipcRenderer.invoke('read-clipboard'),
  writeClipboard: (text) => ipcRenderer.send('write-clipboard', text),
  openLink: (url) => ipcRenderer.send('open-link', url),
  setTheme: (theme) => ipcRenderer.send('set-theme', theme),
  importTheme: () => ipcRenderer.invoke('import-theme'),
  setNotifications: (on) => ipcRenderer.send('set-notifications', on),
  openFolder: (path, editor) => ipcRenderer.invoke('open-folder', path, editor),
  showHtml: (text) => ipcRenderer.invoke('show-html', text),
  openInBrowser: (root, path) => ipcRenderer.invoke('open-in-browser', root, path),
  retry: () => ipcRenderer.send('retry'),
  page: (id, action) => ipcRenderer.send('page', id, action),
  pagePicture: (id) => ipcRenderer.invoke('page-picture', id),
  pageKeys: (letters, tabs) => ipcRenderer.send('page-keys', letters, tabs),
}

contextBridge.exposeInMainWorld('app', bridge)
