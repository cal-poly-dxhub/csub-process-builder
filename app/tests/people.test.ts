// The People screen's Cognito side, against a stand-in client: who's listed as a builder, and which
// account a builder change lands on. Accounts are told apart by their own id, never their email,
// so an account showing someone else's email can't borrow their builder status or catch a change
// meant for them.

import { describe, expect, test } from "vitest";
import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminRemoveUserFromGroupCommand,
  ListUsersCommand,
  ListUsersInGroupCommand,
  type CognitoIdentityProviderClient,
  type UserType,
} from "@aws-sdk/client-cognito-identity-provider";
import { CognitoPeople } from "../server/people.ts";

const user = (id: string, email: string, status = "CONFIRMED"): UserType => ({ Username: id, UserStatus: status as UserType["UserStatus"], Attributes: [{ Name: "email", Value: email }] });

// Pat is a builder. Sam isn't, and has changed their own email to Pat's.
function stand_in() {
  const sent: { name: string; input: Record<string, unknown> }[] = [];
  const client = {
    async send(cmd: { constructor: { name: string }; input: Record<string, unknown> }) {
      sent.push({ name: cmd.constructor.name, input: cmd.input });
      if (cmd instanceof ListUsersInGroupCommand) return { Users: [user("pat-id", "pat@example.edu")] };
      if (cmd instanceof ListUsersCommand) return { Users: [user("pat-id", "pat@example.edu"), user("sam-id", "pat@example.edu")] };
      if (cmd instanceof AdminCreateUserCommand) return { User: user("new-id", String(cmd.input.Username), "FORCE_CHANGE_PASSWORD") };
      return {};
    },
  } as unknown as CognitoIdentityProviderClient;
  return { people: new CognitoPeople(client, "us-west-2_test"), sent };
}

describe("people, in Cognito", () => {
  test("only the account in the group is a builder, whatever email another one shows", async () => {
    const { people } = stand_in();
    expect((await people.list()).map((p) => [p.id, p.email, p.builder])).toEqual([
      ["pat-id", "pat@example.edu", true],
      ["sam-id", "pat@example.edu", false],
    ]);
  });

  test("a builder change goes to the account it names, by id", async () => {
    const { people, sent } = stand_in();
    await people.setBuilder("sam-id", true);
    await people.setBuilder("pat-id", false);
    expect(sent.map((c) => [c.name, c.input.Username])).toEqual([
      [AdminAddUserToGroupCommand.name, "sam-id"],
      [AdminRemoveUserFromGroupCommand.name, "pat-id"],
    ]);
    await expect(people.setBuilder("  ", true)).rejects.toThrow("No account id");
  });

  test("inviting a builder adds the new account to the group by the id Cognito gave it", async () => {
    const { people, sent } = stand_in();
    const person = await people.invite(" New@Example.edu ", true);
    expect(person).toMatchObject({ id: "new-id", email: "new@example.edu", builder: true, status: "Invited" });
    expect(sent.map((c) => [c.name, c.input.Username])).toEqual([
      [AdminCreateUserCommand.name, "new@example.edu"],
      [AdminAddUserToGroupCommand.name, "new-id"],
    ]);
  });
});
