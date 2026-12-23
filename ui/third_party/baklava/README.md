# Baklava, copied

The TypeScript package of [stakwork/baklava](https://github.com/stakwork/baklava)
at commit `3ac59c83972ae4f0034c443ba41ff28922cf3279`: `ts/`, after
`npm ci && npm pack`. **Never change it here:** change it there, then copy again.

| | sha256 |
| --- | --- |
| `stakwork-baklava-0.1.0.tgz` | `ea034d07af150e2286dddb025eab7b869ce6995737230b49496cae7b73feceae` |

It is a copy because that repo is private: the image build and CI could not
fetch it. Once it is public, a normal dependency replaces this folder. The
gateway and strut have the same file.

`package-lock.json` holds its sha512, so `npm ci` refuses any other file.

It asks for Node 22 or later; stadeum-ui's image and CI run 20. npm warns, and
it works there: the gateway's samples and the tests around them (stakwork/mothership
`auth/baklava`, 64 in all) pass on 20.20.2.
