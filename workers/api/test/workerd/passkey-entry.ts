// Runs inside workerd (Miniflare): verifies one registration and one
// assertion produced by the software authenticator, with the real
// @simplewebauthn/server build. Answers {registration, authentication}.
import { verifyRegistrationResponse, verifyAuthenticationResponse } from "@simplewebauthn/server";

export default {
  async fetch(req: Request): Promise<Response> {
    const f = (await req.json()) as any;
    const reg = await verifyRegistrationResponse({
      response: f.registration,
      expectedChallenge: f.registrationChallenge,
      expectedOrigin: "https://generatedart.com",
      expectedRPID: "generatedart.com",
      requireUserVerification: false,
    });
    if (!reg.verified) return Response.json({ registration: false });
    const auth = await verifyAuthenticationResponse({
      response: f.authentication,
      expectedChallenge: f.authenticationChallenge,
      expectedOrigin: "https://generatedart.com",
      expectedRPID: "generatedart.com",
      credential: reg.registrationInfo.credential,
      requireUserVerification: false,
    });
    return Response.json({ registration: true, authentication: auth.verified, newCounter: auth.authenticationInfo.newCounter });
  },
};
