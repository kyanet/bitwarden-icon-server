import { App } from "aws-cdk-lib";

import { readConfig } from "../lib/config";
import { GithubRolesStack } from "../lib/github-roles-stack";
import { IconServerStack } from "../lib/icon-server-stack";

const STACK_NAME = "BitwardenIconServer";

const app = new App();
const config = readConfig(process.env);

new IconServerStack(app, STACK_NAME, config);

// 初回だけ手元からデプロイする。手順は README
const subject = app.node.tryGetContext("githubSubject");
if (subject != null) {
  new GithubRolesStack(app, `${STACK_NAME}GithubRoles`, {
    env: config.env,
    subject: String(subject),
    targetStackName: STACK_NAME,
  });
}
