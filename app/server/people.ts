// The people who can sign in, for the builders' People screen. Invite only: a builder gives an
// email and whether they're a builder too, and Cognito emails them a temporary password (the
// pool's invitation template, in infra/). Nothing here runs locally; there's no pool.

import {
  AdminAddUserToGroupCommand,
  AdminCreateUserCommand,
  AdminRemoveUserFromGroupCommand,
  CognitoIdentityProviderClient,
  ListUsersCommand,
  ListUsersInGroupCommand,
  UsernameExistsException,
  type UserType,
} from "@aws-sdk/client-cognito-identity-provider";
import { BUILDERS } from "./auth.ts";

export interface Person {
  id: string; // the account's own id (Cognito's username), which never changes: what builder changes act on
  email: string; // shown; the account's email, which only an admin can change
  builder: boolean;
  status: string; // "Invited" until they set a password, then "Signed up"
  invitedAt: string;
}

export interface People {
  list(): Promise<Person[]>;
  invite(email: string, builder: boolean): Promise<Person>;
  setBuilder(id: string, builder: boolean): Promise<void>; // by the account's id, never its email
}

const emailOf = (u: UserType) => u.Attributes?.find((a) => a.Name === "email")?.Value ?? u.Username ?? "";

export class CognitoPeople implements People {
  constructor(
    private client: CognitoIdentityProviderClient,
    private poolId: string,
  ) {}

  async list(): Promise<Person[]> {
    const builders = new Set<string>();
    let token: string | undefined;
    do {
      const page = await this.client.send(new ListUsersInGroupCommand({ UserPoolId: this.poolId, GroupName: BUILDERS, NextToken: token }));
      for (const u of page.Users ?? []) if (u.Username) builders.add(u.Username);
      token = page.NextToken;
    } while (token);
    const people: Person[] = [];
    let pageToken: string | undefined;
    do {
      const page = await this.client.send(new ListUsersCommand({ UserPoolId: this.poolId, PaginationToken: pageToken }));
      for (const u of page.Users ?? []) {
        const id = u.Username ?? "";
        people.push({ id, email: emailOf(u), builder: builders.has(id), status: u.UserStatus === "FORCE_CHANGE_PASSWORD" ? "Invited" : "Signed up", invitedAt: u.UserCreateDate?.toISOString() ?? "" });
      }
      pageToken = page.PaginationToken;
    } while (pageToken);
    return people.sort((a, b) => a.email.localeCompare(b.email));
  }

  async invite(email: string, builder: boolean): Promise<Person> {
    const clean = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) throw new Error(`Not an email address: "${email}"`);
    let id: string;
    try {
      const made = await this.client.send(
        new AdminCreateUserCommand({
          UserPoolId: this.poolId,
          Username: clean,
          UserAttributes: [
            { Name: "email", Value: clean },
            { Name: "email_verified", Value: "true" },
          ],
          DesiredDeliveryMediums: ["EMAIL"], // the default is SMS
        }),
      );
      // The pool signs in by email, so Cognito gives the account an id of its own; that's what the
      // group change below and every later one go by.
      id = made.User?.Username ?? clean;
    } catch (e) {
      if (e instanceof UsernameExistsException) throw new Error(`${clean} already has a sign-in`);
      throw e;
    }
    if (builder) await this.client.send(new AdminAddUserToGroupCommand({ UserPoolId: this.poolId, Username: id, GroupName: BUILDERS }));
    return { id, email: clean, builder, status: "Invited", invitedAt: new Date().toISOString() };
  }

  async setBuilder(id: string, builder: boolean): Promise<void> {
    if (!id.trim()) throw new Error("Which person? No account id was given.");
    const cmd = builder ? AdminAddUserToGroupCommand : AdminRemoveUserFromGroupCommand;
    await this.client.send(new cmd({ UserPoolId: this.poolId, Username: id.trim(), GroupName: BUILDERS }));
  }
}

// Locally: the one local builder, and no inviting.
export class NoPeople implements People {
  constructor(private me: string) {}
  async list(): Promise<Person[]> {
    return [{ id: this.me, email: this.me, builder: true, status: "Signed up", invitedAt: "" }];
  }
  async invite(): Promise<Person> {
    throw new Error("There's no sign-in locally, so nobody to invite. Deployed, builders invite people here.");
  }
  async setBuilder(): Promise<void> {
    throw new Error("There's no sign-in locally.");
  }
}
