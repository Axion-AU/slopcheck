export function Profile({ bio }: { bio: string }) {
  return <section dangerouslySetInnerHTML={{ __html: bio }} />;
}
