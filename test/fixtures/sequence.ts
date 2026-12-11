import { defineWorkflow } from "openworkflow";

declare const db: { findUser(id: string): Promise<{ email: string }> };
declare function sendEmail(to: string): Promise<void>;

export const welcome = defineWorkflow<{ userId: string }, { replied: boolean }>(
  { name: "welcome", version: "2" },
  async ({ input, step }) => {
    const user = await step.run({ name: "fetch-user" }, () =>
      db.findUser(input.userId),
    );
    await step.run({ name: "send-email" }, () => sendEmail(user.email));
    await step.sleep("cool-off", "1d");
    await step.sendSignal({ signal: "user-welcomed", data: input.userId });
    const reply = await step.waitForSignal<string>({
      name: "await-reply",
      signal: "reply",
      timeout: "7d",
    });
    return { replied: reply !== null };
  },
);
