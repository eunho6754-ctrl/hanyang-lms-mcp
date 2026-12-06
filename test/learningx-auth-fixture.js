export const origin='https://learning.hanyang.ac.kr';
export const fakeToken=(exp=Math.floor(Date.now()/1000)+7200,nonce=0)=>`${btoa('{}').replace(/=+$/,'')}.${btoa(JSON.stringify({exp,nonce})).replace(/=+$/,'')}.FAKE_SIGNATURE`;
export const form=(action='/learningx/lti/launch')=>`<form method="post" action="${action}">
<input type="hidden" name="lti_message_type" value="basic-lti-launch-request">
<input type="hidden" name="oauth_consumer_key" value="CONSUMER">
<input type="hidden" name="oauth_signature" value="SIGN&amp;ATURE+&#61;">
</form>`;
export function withLaunch(reader,{token=()=>fakeToken(),launchHTML=form(),launchStatus=200}={}) {
  const launches=[];
  const fetcher=async(address,init)=>{
    const u=new URL(address);
    if(u.pathname.includes('/external_tools/')||u.pathname==='/learningx/lti/launch') {
      launches.push({address,init});
      if(u.pathname.startsWith('/api/v1/'))return Response.json({id:3,url:origin+'/courses/'+u.pathname.split('/')[4]+'/external_tools/sessionless_launch?verifier=SIGNED_URL_SECRET'},{status:launchStatus});
      if(init.method==='POST')return new Response('launched',{headers:{'Set-Cookie':`xn_api_token=${token()}; Path=/; Secure; HttpOnly`}});
      return new Response(launchHTML,{headers:{'Set-Cookie':'launch_session=COOKIE_SECRET; Path=/; Secure; HttpOnly'}});
    }
    return reader(address,init);
  };
  return {fetcher,launches};
}
