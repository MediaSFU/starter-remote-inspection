import React, { useRef } from "react";
import type {
  PreJoinPageOptions,
  CreateMediaSFURoomOptions,
  JoinMediaSFURoomOptions,
  Credentials,
  CreateJoinRoomError,
  CreateJoinRoomResponse,
  CreateJoinRoomType,
} from "mediasfu-reactjs";
import { MediasfuGeneric, PreJoinPage } from "mediasfu-reactjs";

/**
 * Room creation through MediaBack's custom-agents proxy
 * (POST /v1/custom-agents/rooms), the mediasfu.com equivalent of
 * mediasfu-ai-agents' `/createRoom`. The server holds the account credential
 * and fixes the room shape; the page only sends a display name. The SDK's
 * credentials are placeholders and never leave the page.
 */
export const AGENT_PROXY_PLACEHOLDER_CREDENTIALS = Object.freeze({
  apiUserName: "agentsProxy",
  apiKey: "0".repeat(64),
});

const createIdempotencyKey = () => {
  const random =
    typeof globalThis.crypto?.randomUUID === "function"
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 18)}`;
  return `agent-faces-${random}`.slice(0, 128);
};

export const AGENT_ROOM_PATH = "/v1/custom-agents/rooms";

export function createRoomFunction(
  apiBaseUrl: string,
  { roomPath = AGENT_ROOM_PATH, onError }: { roomPath?: string; onError?: (message: string, status: number) => void } = {}
): CreateJoinRoomType {
  // One key per mounted room attempt, so SDK retries do not mint extra rooms.
  const idempotencyKey = createIdempotencyKey();
  return async ({
    payload,
  }: {
    payload: JoinMediaSFURoomOptions | CreateMediaSFURoomOptions;
    apiUserName: string;
    apiKey: string;
    localLink?: string;
  }): Promise<{
    data: CreateJoinRoomResponse | CreateJoinRoomError | null;
    success: boolean;
  }> => {
    try {
      const response = await fetch(`${apiBaseUrl}${roomPath}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({ userName: (payload as any)?.userName || "visitor" }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || (data && (data as any).success === false)) {
        const message = (data as any)?.message || `Unable to start the agent (${response.status}).`;
        onError?.(message, response.status);
        return {
          data: { error: message },
          success: false,
        };
      }
      return { data, success: true };
    } catch (error) {
      onError?.("Unable to reach the agent service.", 0);
      return {
        data: { error: "Unable to reach the agent service." },
        success: false,
      };
    }
  };
}

export interface MediaSFUHandlerProps {
  action: "create" | "join";
  duration?: number;
  capacity?: number;
  name: string;
  meetingID?: string;
  sourceParameters: Record<string, any>;
  updateSourceParameters: (params: Record<string, any>) => void;
  /** API base URL – e.g. https://mediasfu.com */
  apiBaseUrl?: string;
  /** Unused: kept for engine signature compatibility; the proxy owns credentials. */
  credentials?: { apiUserName: string; apiKey: string };
  /** The route on your server that creates the room. */
  roomPath?: string;
  /** Called once when the proxy refuses or can't be reached. */
  onRoomError?: (message: string, status: number) => void;
}

/**
 * MediaSFUHandler Component (Widget-adapted)
 *
 * Accepts credentials and apiBaseUrl via props rather than process.env.
 */
const MediaSFUHandler: React.FC<MediaSFUHandlerProps> = ({
  action,
  duration,
  capacity,
  name,
  meetingID,
  sourceParameters,
  updateSourceParameters,
  apiBaseUrl = "https://mediasfu.com",
  credentials: credentialsProp,
  roomPath,
  onRoomError,
}) => {
  const noUIOptions = useRef<
    CreateMediaSFURoomOptions | JoinMediaSFURoomOptions | undefined
  >(undefined);
  // Placeholders only: room creation goes through the server proxy.
  const credentials = useRef<Credentials | undefined>({ ...AGENT_PROXY_PLACEHOLDER_CREDENTIALS });
  const onRoomErrorRef = useRef(onRoomError);
  onRoomErrorRef.current = onRoomError;
  const roomFunction = useRef(
    createRoomFunction(apiBaseUrl, {
      roomPath,
      onError: (message, status) => onRoomErrorRef.current?.(message, status),
    })
  );

  try {
    if (action === "create") {
      // Prepare parameters for creating a room for MediaSFU with one-way production and egress support
      noUIOptions.current = {
        action: "create",
        duration: duration || 15,
        capacity: capacity || 5,
        userName: name || "agent",
        eventType: "conference",
        recordOnly: false, // One-way production and egress support
        dataBuffer: true, // Buffer data for egress support
        bufferType: "all",
      };
    } else if (action === "join") {
      if (!meetingID) {
        throw new Error("Meeting ID is required for joining a room.");
      }

      // Prepare parameters for joining a room
      noUIOptions.current = {
        action: "join",
        userName: name || "agent",
        meetingID,
      };
    } else {
      throw new Error('Invalid action. Must be either "create" or "join".');
    }
  } catch (error) {
    console.error("Error handling MediaSFU action:", error);
  }

  // return (<>  </>);

  return (
    <div
      style={{
        width: 0,
        height: 0,
        maxHeight: 0,
        maxWidth: 0,
        overflow: "hidden",
      }}
    >
      {noUIOptions.current && (
        <MediasfuGeneric
          PrejoinPage={(options: any) => <PreJoinPage {...options} />}
          sourceParameters={sourceParameters}
          updateSourceParameters={updateSourceParameters}
          returnUI={false}
          noUIPreJoinOptions={noUIOptions.current}
          connectMediaSFU={true}
          credentials={credentials.current}
          joinMediaSFURoom={roomFunction.current}
          createMediaSFURoom={roomFunction.current}
        />
      )}
    </div>
  );
};

export default MediaSFUHandler;
