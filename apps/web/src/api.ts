const API_URL=import.meta.env.VITE_API_URL ?? (import.meta.env.DEV?"http://127.0.0.1:3001":"");

export function getToken(){
  const token=sessionStorage.getItem("finova_token");
  if(token)return token;
  const legacyToken=localStorage.getItem("finova_token");
  if(legacyToken){
    sessionStorage.setItem("finova_token",legacyToken);
    localStorage.removeItem("finova_token");
  }
  return legacyToken;
}
export function setToken(token:string|null){
  if(token)sessionStorage.setItem("finova_token",token);
  else sessionStorage.removeItem("finova_token");
  localStorage.removeItem("finova_token");
}

export async function api<T>(path:string,options:RequestInit={}):Promise<T>{
  const token=getToken();
  const response=await fetch(`${API_URL}${path}`,{
    ...options,
    headers:{"Content-Type":"application/json",...(token?{Authorization:`Bearer ${token}`}:{ }),...options.headers}
  });
  const text=await response.text();
  const body=text?JSON.parse(text):null;
  if(response.status===401&&token){
    setToken(null);
    window.dispatchEvent(new Event("finova:session-expired"));
  }
  if(!response.ok)throw new Error(body?.message??`Request failed (${response.status})`);
  return body as T;
}
