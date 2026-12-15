'use client';

export default function WorkspaceError({retry}:{error:unknown;retry:()=>void}){
 return <main className="loading" role="alert">
   <h2>Unable to open the workspace</h2>
   <p>Check your connection and try loading the page again.</p>
   <button className="primary" onClick={retry}>Try again</button>
 </main>;
}
