import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
} from "@aws-sdk/lib-dynamodb";
import { getAuthConfig } from "./config";

export type OAuthStateRecord = {
  codeVerifier: string;
  returnTo: string;
};

export type SessionRecord = {
  accessToken: string;
  accessTokenExpiresAt: number;
  displayName?: string;
  displayNameSubject?: string;
  expiresAt: number;
  refreshToken: string;
  revision?: string;
};

type StoredOAuthState = {
  PK: string;
  SK: "OAUTH_STATE";
  CodeVerifier: string;
  ExpiresAt: number;
  ReturnTo: string;
};

type StoredSession = {
  PK: string;
  SK: "SESSION";
  AccessToken: string;
  AccessTokenExpiresAt: number;
  DisplayName?: string;
  DisplayNameSubject?: string;
  ExpiresAt: number;
  RefreshToken: string;
  Revision?: string;
  Revoked?: boolean;
};

let cachedClient: DynamoDBDocumentClient | undefined;

function client(): DynamoDBDocumentClient {
  if (!cachedClient) {
    const { region } = getAuthConfig();
    cachedClient = DynamoDBDocumentClient.from(new DynamoDBClient({ region }), {
      marshallOptions: { removeUndefinedValues: true },
    });
  }
  return cachedClient;
}

function key(prefix: "STATE" | "SESSION", opaqueValue: string): string {
  const digest = createHash("sha256").update(opaqueValue, "utf8").digest("hex");
  return `${prefix}#${digest}`;
}

export async function putOAuthState(
  opaqueState: string,
  record: OAuthStateRecord,
  expiresAt: number,
): Promise<void> {
  const { sessionTable } = getAuthConfig();
  const item: StoredOAuthState = {
    PK: key("STATE", opaqueState),
    SK: "OAUTH_STATE",
    CodeVerifier: record.codeVerifier,
    ExpiresAt: expiresAt,
    ReturnTo: record.returnTo,
  };
  await client().send(
    new PutCommand({
      TableName: sessionTable,
      Item: item,
      ConditionExpression: "attribute_not_exists(PK)",
    }),
  );
}

export async function consumeOAuthState(
  opaqueState: string,
): Promise<OAuthStateRecord | null> {
  const { sessionTable } = getAuthConfig();
  const result = await client().send(
    new DeleteCommand({
      TableName: sessionTable,
      Key: { PK: key("STATE", opaqueState), SK: "OAUTH_STATE" },
      ReturnValues: "ALL_OLD",
    }),
  );
  const item = result.Attributes as StoredOAuthState | undefined;
  if (!item || item.ExpiresAt <= Math.floor(Date.now() / 1000)) {
    return null;
  }
  return { codeVerifier: item.CodeVerifier, returnTo: item.ReturnTo };
}

export async function putSession(
  opaqueSessionId: string,
  record: SessionRecord,
): Promise<void> {
  const { sessionTable } = getAuthConfig();
  const item: StoredSession = {
    PK: key("SESSION", opaqueSessionId),
    SK: "SESSION",
    AccessToken: record.accessToken,
    AccessTokenExpiresAt: record.accessTokenExpiresAt,
    DisplayName: record.displayName,
    DisplayNameSubject: record.displayNameSubject,
    ExpiresAt: record.expiresAt,
    RefreshToken: record.refreshToken,
    Revision: randomBytes(16).toString("hex"),
  };
  await client().send(
    new PutCommand({
      TableName: sessionTable,
      Item: item,
      ConditionExpression: "attribute_not_exists(PK)",
    }),
  );
}

/** A refresh can replace only the still-live version it actually read. */
export async function replaceSession(
  opaqueSessionId: string, previous: SessionRecord, next: SessionRecord,
): Promise<boolean> {
  const { sessionTable } = getAuthConfig();
  const revisionCondition = previous.revision
    ? "#revision = :revision" : "attribute_not_exists(#revision)";
  try {
    await client().send(new PutCommand({
      TableName: sessionTable,
      Item: {
        PK: key("SESSION", opaqueSessionId), SK: "SESSION",
        AccessToken: next.accessToken, AccessTokenExpiresAt: next.accessTokenExpiresAt,
        DisplayName: next.displayName, DisplayNameSubject: next.displayNameSubject,
        ExpiresAt: previous.expiresAt,
        RefreshToken: next.refreshToken, Revision: randomBytes(16).toString("hex"),
      },
      ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(#revoked)"
        + " AND #expires > :now AND #token = :expectedToken AND " + revisionCondition,
      ExpressionAttributeNames: {
        "#revoked": "Revoked", "#expires": "ExpiresAt",
        "#token": "AccessToken", "#revision": "Revision",
      },
      ExpressionAttributeValues: {
        ":now": Math.floor(Date.now() / 1000), ":expectedToken": previous.accessToken,
        ...(previous.revision ? { ":revision": previous.revision } : {}),
      },
    }));
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") return false;
    throw error;
  }
}

export async function getSession(
  opaqueSessionId: string,
): Promise<SessionRecord | null> {
  const { sessionTable } = getAuthConfig();
  const result = await client().send(
    new GetCommand({
      TableName: sessionTable,
      Key: { PK: key("SESSION", opaqueSessionId), SK: "SESSION" },
      ConsistentRead: true,
    }),
  );
  const item = result.Item as StoredSession | undefined;
  if (!item || Object.hasOwn(item, "Revoked")
    || typeof item.AccessToken !== "string" || typeof item.RefreshToken !== "string"
    || !Number.isFinite(item.ExpiresAt) || !Number.isFinite(item.AccessTokenExpiresAt)) {
    return null;
  }
  return {
    accessToken: item.AccessToken,
    accessTokenExpiresAt: item.AccessTokenExpiresAt,
    displayName: item.DisplayName,
    displayNameSubject: item.DisplayNameSubject,
    expiresAt: item.ExpiresAt,
    refreshToken: item.RefreshToken,
    revision: item.Revision,
  };
}

export async function deleteSession(opaqueSessionId: string): Promise<void> {
  const { sessionTable } = getAuthConfig();
  try {
    await client().send(new PutCommand({
      TableName: sessionTable,
      // Keep a credential-free tombstone through the maximum session lifetime.
      // Late refresh writes cannot restore it, even from another Web instance.
      Item: { PK: key("SESSION", opaqueSessionId), SK: "SESSION", Revoked: true,
        ExpiresAt: Math.floor(Date.now() / 1000) + 8 * 60 * 60 },
      // Unknown cookie IDs cannot create stored tombstones. A live row must
      // exist; an already revoked/expired-and-removed row is safely idempotent.
      ConditionExpression: "attribute_exists(PK) AND attribute_not_exists(Revoked)",
    }));
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") return;
    throw error;
  }
}
