// Lets the portal know it is running inside the desktop app, should a page
// ever want to behave differently there. Exposes nothing else.
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('iEnergyDesktop', { isDesktop: true });
