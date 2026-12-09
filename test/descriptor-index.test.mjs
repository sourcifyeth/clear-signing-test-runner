import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path, { dirname, join } from "node:path";
import { afterEach, describe, it } from "node:test";
import { serializeTransaction, toFunctionSelector } from "viem";

import {
  buildIndexFromDescriptorFile,
  commonAncestorDir,
  toPosixRelativePath,
} from "../dist/descriptor-index.js";
import { runTests } from "../dist/runner.js";

const CONTRACT = "0x1111111111111111111111111111111111111111";
const PONG_SEL = toFunctionSelector("pong(uint256 value)");

function makePongTx(to) {
  return serializeTransaction({
    chainId: 1,
    type: "eip1559",
    to,
    nonce: 0,
    gas: 21000n,
    maxFeePerGas: 1n,
    maxPriorityFeePerGas: 1n,
    data:
      PONG_SEL +
      "000000000000000000000000000000000000000000000000000000000000002a",
  });
}

async function writeJson(filePath, data) {
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(data, null, 2), "utf-8");
}

describe("commonAncestorDir", { concurrency: false }, () => {
  const dirs = [];

  async function makeTmp() {
    const d = await mkdtemp(join(tmpdir(), "cs-runner-test-"));
    dirs.push(d);
    return d;
  }

  afterEach(async () => {
    while (dirs.length > 0) {
      const d = dirs.pop();
      if (d) await rm(d, { recursive: true, force: true });
    }
  });

  it("computes common ancestors for Windows drive-letter, forward-slash, root, and mixed-case paths", () => {
    assert.equal(
      commonAncestorDir(
        [
          "C:\\tmp\\dir with spaces\\café\\a\\main.json",
          "C:\\tmp\\dir with spaces\\café\\b\\base.json",
        ],
        path.win32,
      ),
      "C:\\tmp\\dir with spaces\\café",
    );

    assert.equal(
      commonAncestorDir(["C:\\a\\main.json", "C:\\b\\base.json"], path.win32),
      "C:\\",
    );

    assert.equal(
      commonAncestorDir(["C:\\x.json", "C:\\y.json"], path.win32),
      "C:\\",
    );

    assert.equal(
      commonAncestorDir(["C:/proj/a/x.json", "C:/proj/b/y.json"], path.win32),
      "C:\\proj",
    );

    assert.equal(
      commonAncestorDir(
        ["C:\\Proj\\Sub\\a.json", "c:\\proj\\sub\\b.json"],
        path.win32,
      ),
      "C:\\Proj\\Sub",
    );

    assert.equal(
      commonAncestorDir(["C:\\a\\b\\only.json"], path.win32),
      "C:\\a\\b",
    );
  });

  it("supports Windows UNC share roots and rejects different drive/share roots", () => {
    assert.equal(
      commonAncestorDir(
        [
          "\\\\server\\share\\a\\x.json",
          "\\\\server\\share\\b\\y.json",
        ],
        path.win32,
      ),
      "\\\\server\\share\\",
    );

    assert.throws(
      () =>
        commonAncestorDir(
          ["C:\\proj\\a.json", "D:\\proj\\b.json"],
          path.win32,
        ),
      /different roots/,
    );

    assert.throws(
      () =>
        commonAncestorDir(
          ["\\\\server\\share1\\a.json", "\\\\server\\share2\\b.json"],
          path.win32,
        ),
      /different roots/,
    );
  });

  it("computes common ancestors for POSIX paths including root and duplicates", () => {
    assert.equal(
      commonAncestorDir(
        [
          "/tmp/dir with spaces/café/a/main.json",
          "/tmp/dir with spaces/café/b/base.json",
        ],
        path.posix,
      ),
      "/tmp/dir with spaces/café",
    );

    assert.equal(
      commonAncestorDir(["/a/x.json", "/b/y.json"], path.posix),
      "/",
    );

    assert.equal(commonAncestorDir(["/a/b/only.json"], path.posix), "/a/b");

    assert.equal(
      commonAncestorDir(["/a/b/x.json", "/a/b/x.json"], path.posix),
      "/a/b",
    );
  });

  it("handles relative paths against current working directory", async () => {
    const tmp = await makeTmp();
    const prev = process.cwd();
    process.chdir(tmp);
    try {
      assert.equal(
        commonAncestorDir(["sub/a/main.json", "sub/b/base.json"]),
        join(process.cwd(), "sub"),
      );
    } finally {
      process.chdir(prev);
    }
  });

  it("rejects empty arrays and empty path entries", () => {
    assert.throws(() => commonAncestorDir([]), /no paths/);
    assert.throws(() => commonAncestorDir([""]), /empty path/);
    assert.throws(() => commonAncestorDir(["/a/x.json", ""]), /empty path/);
  });

  it("normalizes RegistryIndex paths to POSIX slashes via toPosixRelativePath", () => {
    assert.equal(
      toPosixRelativePath(
        "C:\\tmp\\reg tree\\café",
        "C:\\tmp\\reg tree\\café\\registry\\demo\\calldata.json",
        path.win32,
      ),
      "registry/demo/calldata.json",
    );

    assert.equal(
      toPosixRelativePath(
        "/tmp/reg/cafe",
        "/tmp/reg/cafe/registry/demo/calldata.json",
        path.posix,
      ),
      "registry/demo/calldata.json",
    );
  });
});

describe(
  "buildIndexFromDescriptorFile & runTests cross-platform portability",
  { concurrency: false },
  () => {
    const dirs = [];

    async function makeTmp() {
      const d = await mkdtemp(join(tmpdir(), "cs-runner-e2e-"));
      dirs.push(d);
      return d;
    }

    afterEach(async () => {
      while (dirs.length > 0) {
        const d = dirs.pop();
        if (d) await rm(d, { recursive: true, force: true });
      }
    });

    it("passes single-descriptor fallback with includes, spaces, and Unicode", async () => {
      const tmp = await makeTmp();
      const base = join(tmp, "single tree", "café");
      await writeJson(join(base, "shared", "base.json"), {
        metadata: { owner: "Demo Protocol" },
        display: { formats: { "unused(uint256 x)": { intent: "Unused" } } },
      });

      const descPath = join(base, "sub", "calldata-Demo.json");
      await writeJson(descPath, {
        includes: "../shared/base.json",
        context: {
          contract: { deployments: [{ chainId: 1, address: CONTRACT }] },
        },
        display: {
          formats: {
            "pong(uint256 value)": {
              intent: "Pong value",
              fields: [{ path: "value", label: "Value", format: "raw" }],
            },
          },
        },
      });

      const testsPath = join(base, "sub", "calldata-Demo.tests.json");
      await writeJson(testsPath, {
        descriptor: "./calldata-Demo.json",
        tests: [
          {
            description: "pong single tree with include",
            rawTx: makePongTx(CONTRACT),
            expected: {
              intent: "Pong value",
              owner: "Demo Protocol",
              fields: [{ label: "Value", value: "42" }],
            },
          },
        ],
      });

      const bundle = await buildIndexFromDescriptorFile(descPath);
      assert.equal(bundle.descriptorDirectory, base);
      const indexedPath = bundle.index.calldataIndex[`eip155:1:${CONTRACT}`];
      assert.equal(indexedPath, "sub/calldata-Demo.json");
      assert.equal(indexedPath?.includes("\\"), false);

      const results = await runTests({
        testsFile: testsPath,
        outputFile: join(tmp, "out-single.json"),
      });
      assert.equal(results.cases[0]?.status, "pass");
      assert.deepEqual(results.cases[0]?.rendered, {
        intent: "Pong value",
        owner: "Demo Protocol",
        fields: [{ label: "Value", value: "42" }],
      });
    });

    it("passes registry calldata (shared ../../ercs and sibling includes) and EIP-712 POSIX index normalization", async () => {
      const tmp = await makeTmp();
      const regRoot = join(tmp, "reg tree", "café");

      await writeJson(join(regRoot, "ercs", "shared.json"), {
        metadata: { owner: "Registry Protocol" },
        display: { formats: { "unused(uint256 x)": { intent: "Unused" } } },
      });
      const descErcs = join(regRoot, "registry", "demo", "calldata-Demo.json");
      await writeJson(descErcs, {
        includes: "../../ercs/shared.json",
        context: {
          contract: { deployments: [{ chainId: 1, address: CONTRACT }] },
        },
        display: {
          formats: {
            "pong(uint256 value)": {
              intent: "Pong value",
              fields: [{ path: "value", label: "Value", format: "raw" }],
            },
          },
        },
      });
      const testsErcs = join(
        regRoot,
        "registry",
        "demo",
        "tests",
        "calldata-Demo.tests.json",
      );
      await writeJson(testsErcs, {
        descriptor: "../calldata-Demo.json",
        tests: [
          {
            description: "pong registry shared ercs include",
            rawTx: makePongTx(CONTRACT),
            expected: {
              intent: "Pong value",
              owner: "Registry Protocol",
              fields: [{ label: "Value", value: "42" }],
            },
          },
        ],
      });

      await writeJson(join(regRoot, "registry", "demo2", "common.json"), {
        metadata: { owner: "Sibling Protocol" },
        display: { formats: { "unused(uint256 x)": { intent: "Unused" } } },
      });
      const addr2 = "0x2222222222222222222222222222222222222222";
      const descSibling = join(
        regRoot,
        "registry",
        "demo2",
        "calldata-Sibling.json",
      );
      await writeJson(descSibling, {
        includes: "common.json",
        context: {
          contract: { deployments: [{ chainId: 1, address: addr2 }] },
        },
        display: {
          formats: {
            "pong(uint256 value)": {
              intent: "Pong value",
              fields: [{ path: "value", label: "Value", format: "raw" }],
            },
          },
        },
      });
      const testsSibling = join(
        regRoot,
        "registry",
        "demo2",
        "tests",
        "calldata-Sibling.tests.json",
      );
      await writeJson(testsSibling, {
        descriptor: "../calldata-Sibling.json",
        tests: [
          {
            description: "pong registry sibling include",
            rawTx: makePongTx(addr2),
            expected: {
              intent: "Pong value",
              owner: "Sibling Protocol",
              fields: [{ label: "Value", value: "42" }],
            },
          },
        ],
      });

      const addr3 = "0x3333333333333333333333333333333333333333";
      const descEip712 = join(
        regRoot,
        "registry",
        "demo-eip712",
        "eip712-Demo.json",
      );
      await writeJson(descEip712, {
        context: {
          eip712: { deployments: [{ chainId: 1, address: addr3 }] },
        },
        display: {
          formats: {
            "Mail(string contents)": {
              intent: "Sign mail",
              fields: [
                { path: "contents", label: "Contents", format: "raw" },
              ],
            },
          },
        },
      });
      const testsEip712 = join(
        regRoot,
        "registry",
        "demo-eip712",
        "tests",
        "eip712-Demo.tests.json",
      );
      await writeJson(testsEip712, {
        descriptor: "../eip712-Demo.json",
        tests: [
          {
            description: "eip712 mail signing",
            data: {
              types: {
                EIP712Domain: [
                  { name: "name", type: "string" },
                  { name: "chainId", type: "uint256" },
                  { name: "verifyingContract", type: "address" },
                ],
                Mail: [{ name: "contents", type: "string" }],
              },
              primaryType: "Mail",
              domain: { name: "MailApp", chainId: 1, verifyingContract: addr3 },
              message: { contents: "Hello" },
            },
            expected: {
              intent: "Sign mail",
              fields: [{ label: "Contents", value: "Hello" }],
            },
          },
        ],
      });

      const bundle = await buildIndexFromDescriptorFile(descSibling);
      assert.equal(bundle.descriptorDirectory, regRoot);
      assert.equal(
        bundle.index.calldataIndex[`eip155:1:${CONTRACT}`],
        "registry/demo/calldata-Demo.json",
      );
      assert.equal(
        bundle.index.calldataIndex[`eip155:1:${addr2}`],
        "registry/demo2/calldata-Sibling.json",
      );
      assert.equal(
        bundle.index.typedDataIndex[`eip155:1:${addr3}`]?.Mail?.[0]?.path,
        "registry/demo-eip712/eip712-Demo.json",
      );

      const resErcs = await runTests({
        testsFile: testsErcs,
        outputFile: join(tmp, "out-ercs.json"),
      });
      assert.equal(resErcs.cases[0]?.status, "pass");
      assert.equal(resErcs.cases[0]?.rendered?.owner, "Registry Protocol");

      const resSibling = await runTests({
        testsFile: testsSibling,
        outputFile: join(tmp, "out-sibling.json"),
      });
      assert.equal(resSibling.cases[0]?.status, "pass");

      const resEip712 = await runTests({
        testsFile: testsEip712,
        outputFile: join(tmp, "out-eip712.json"),
      });
      assert.equal(resEip712.cases[0]?.status, "pass");
      assert.deepEqual(resEip712.cases[0]?.rendered, {
        intent: "Sign mail",
        fields: [{ label: "Contents", value: "Hello" }],
      });
    });
  },
);
