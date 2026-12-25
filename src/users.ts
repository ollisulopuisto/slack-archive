import path from "path";

import { slackErrorCode } from "./slack-errors.js";
import { getWebClient } from "./web-client.js";
import { Message, User, Users } from "./interfaces.js";
import { getAvatarFilePath } from "./config.js";
import { getUsers } from "./data-load.js";
import { downloadURL } from "./download-files.js";
import ora from "ora";

// We'll redownload users every run, but only once per user
// To keep track, we'll keep the ids in these sets
const usersRefetchedThisRun = new Set<string>();
const avatarsRefetchedThisRun = new Set<string>();

export async function downloadUser(
  item: Message | any,
  users: Users,
): Promise<User | null> {
  if (!item.user) return null;

  // Asked already, whatever the answer was. This is called for every message
  // in the archive.
  if (usersRefetchedThisRun.has(item.user)) return users[item.user] || null;
  usersRefetchedThisRun.add(item.user);

  const spinner = ora(`Downloading info for user ${item.user}...`).start();
  let user: User | undefined;

  try {
    user =
      item.user === "U00"
        ? ({} as User)
        : (await getWebClient().users.info({ user: item.user })).user;
  } catch (error) {
    // Somebody from another workspace, or an account that is gone altogether.
    // Their messages are still worth archiving, and so is everybody else's.
    const code = slackErrorCode(error);
    if (code !== "user_not_found" && code !== "user_not_visible") throw error;
    spinner.warn(`Slack does not say who ${item.user} is: ${code}`);
    return users[item.user] || null;
  }

  if (user) {
    spinner.succeed(`Downloaded info for user ${item.user} (${user.name})`);
    return (users[item.user] = user);
  }

  return null;
}

/**
 * Fetch every member of the workspace, not only the ones who happened to post.
 *
 * Users used to be discovered one at a time: `users.info` for the author of
 * each downloaded message. Anyone who never wrote in an archived channel was
 * therefore missing, and `getName` falls back to printing the raw id, so the
 * archive showed `U2GV75QA2` where a person belonged. One paginated call
 * answers for everybody, including the deactivated - who are exactly the people
 * whose names nothing else can still resolve.
 */
export async function downloadAllUsers(users: Users): Promise<number> {
  const spinner = ora(`Downloading the member list...`).start();
  let cursor: string | undefined = undefined;
  let added = 0;

  try {
    do {
      const response = await getWebClient().users.list({
        limit: 200,
        cursor,
      });

      for (const user of response.members || []) {
        if (!user.id) continue;
        if (!users[user.id]) added++;
        users[user.id] = user;
        usersRefetchedThisRun.add(user.id);
      }

      cursor = response.response_metadata?.next_cursor || undefined;
      spinner.text = `Downloading the member list (${
        Object.keys(users).length
      })...`;
    } while (cursor);

    spinner.succeed(
      `Downloaded the member list: ${
        Object.keys(users).length
      } members, ${added} new.`,
    );
  } catch (error) {
    // Not fatal. A token without users:read still archives messages; it just
    // resolves fewer names, which is what it did before this existed.
    spinner.fail(`Could not download the member list: ${error}`);
  }

  return added;
}

export async function downloadAvatars() {
  const users = await getUsers();
  const userIds = Object.keys(users);
  const spinner = ora(`Downloading avatars (0/${userIds.length})`).start();

  for (const [i, userId] of userIds.entries()) {
    spinner.text = `Downloading avatars (${i + 1}/${userIds.length})`;
    await downloadAvatarForUser(users[userId]);
  }

  spinner.stop();
}

async function downloadAvatarForUser(user?: User | null) {
  if (!user || !user.id || avatarsRefetchedThisRun.has(user.id)) {
    return;
  }

  const { profile } = user;

  if (!profile || !profile.image_512) {
    return;
  }

  try {
    const filePath = getAvatarFilePath(
      user.id!,
      path.extname(profile.image_512),
    );
    await downloadURL(profile.image_512, filePath, {
      authorize: false,
      force: true,
    });
    avatarsRefetchedThisRun.add(user.id!);
  } catch (error) {
    console.warn(`Failed to download avatar for user ${user.id!}`, error);
  }
}

export function getName(userId: string | undefined, users: Users) {
  if (!userId) return "Unknown";
  const user = users[userId];
  if (!user) return userId;

  return user.profile?.display_name || user.profile?.real_name || user.name;
}
