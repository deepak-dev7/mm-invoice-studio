import {contextBridge,ipcRenderer} from 'electron'
contextBridge.exposeInMainWorld('studio',{call:(action:string,...args:unknown[])=>ipcRenderer.invoke('studio',action,args)})
