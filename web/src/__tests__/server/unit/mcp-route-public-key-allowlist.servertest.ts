import { assertMcpPublicKeyAllowed } from "@/src/pages/api/public/mcp";
import { ForbiddenError } from "@langfuse/shared";

describe("MCP route public key allowlist", () => {
  it("allows every key when the allowlist is empty", () => {
    expect(() =>
      assertMcpPublicKeyAllowed({
        publicKey: "pk-lf-any",
        isInAppAgentKey: false,
        allowedPublicKeys: [],
      }),
    ).not.toThrow();
  });

  it("allows a listed key", () => {
    expect(() =>
      assertMcpPublicKeyAllowed({
        publicKey: "pk-lf-gateway",
        isInAppAgentKey: false,
        allowedPublicKeys: ["pk-lf-other", "pk-lf-gateway"],
      }),
    ).not.toThrow();
  });

  it("rejects an unlisted key with ForbiddenError", () => {
    expect(() =>
      assertMcpPublicKeyAllowed({
        publicKey: "pk-lf-shared-tracing-key",
        isInAppAgentKey: false,
        allowedPublicKeys: ["pk-lf-gateway"],
      }),
    ).toThrow(ForbiddenError);
  });

  it("rejects a missing public key when an allowlist is set", () => {
    expect(() =>
      assertMcpPublicKeyAllowed({
        publicKey: undefined,
        isInAppAgentKey: undefined,
        allowedPublicKeys: ["pk-lf-gateway"],
      }),
    ).toThrow(ForbiddenError);
  });

  it("always allows in-app agent keys", () => {
    expect(() =>
      assertMcpPublicKeyAllowed({
        publicKey: "pk-lf-in-app-agent",
        isInAppAgentKey: true,
        allowedPublicKeys: ["pk-lf-gateway"],
      }),
    ).not.toThrow();
  });
});
