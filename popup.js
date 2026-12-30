'use strict';
const api=globalThis.browser||chrome,control=document.querySelector('input'),status=document.querySelector('#state');
async function storage(method,value){
 if(globalThis.browser)return api.storage.local[method](value);
 return new Promise((ok,no)=>api.storage.local[method](value,r=>api.runtime.lastError?no(Error()):ok(r)));
}
function display(on){
 control.checked=on;control.disabled=false;
 status.textContent=on?'Поиск включён':'Поиск выключен';
}
storage('get','enabled').then(r=>display(r.enabled!==false)).catch(()=>status.textContent='Настройки недоступны');
control.onchange=async()=>{
 control.disabled=true;
 try{await storage('set',{enabled:control.checked});display(control.checked);}
 catch{display(!control.checked);status.textContent='Не удалось изменить настройку';}
};
