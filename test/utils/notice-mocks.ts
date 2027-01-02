/**
 * The writers that take many notices or lessons at once (NotificationsService `notifyMany` and `recipientsPerLesson`), over a mock that has the ones that take one: a spec says what is
 * told with `notifyUsers` and whom a lesson reaches with `recipientsForLessons`, and reads them as it did.
 */
export function withManyNotices<T extends { notifyUsers: jest.Mock; recipientsForLessons: jest.Mock }>(notifications: T): T & { notifyMany: jest.Mock; recipientsPerLesson: jest.Mock } {
  return Object.assign(notifications, {
    notifyMany: jest.fn(async (tx: unknown, notices: unknown[]) => {
      for (const notice of notices) await notifications.notifyUsers(tx, notice);
      return notices.length;
    }),
    recipientsPerLesson: jest.fn(async (tx: unknown, scopes: unknown[]) => {
      const audiences: unknown[] = [];
      for (const scope of scopes) audiences.push(await notifications.recipientsForLessons(tx, [scope]));
      return audiences;
    }),
  });
}
