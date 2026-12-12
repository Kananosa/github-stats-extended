import axios from "axios";

// See https://github.com/stats-organization/github-stats-extended/pull/27#discussion_r2712184285
const fetchWakatimeStats = async ({
  username,
  api_domain: _,
}: {
  username: string;
  api_domain: string;
}): Promise<unknown> => {
  if (!username) {
    throw new Error("missing parameter: username");
  }

  const res = await axios.get<unknown>(
    `${window.location.origin}/api/wakatime-proxy?username=${username}`,
  );

  return res.data;
};

export { fetchWakatimeStats };
export default fetchWakatimeStats;
