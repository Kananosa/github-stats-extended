import { useCallback, useState } from "react";
import type { JSX } from "react";
import { FaGithub as GithubIcon } from "react-icons/fa";
import { useDispatch } from "react-redux";

import {
  GITHUB_APP_SETTINGS_URL,
  GITHUB_PRIVATE_AUTH_URL,
  WORKERS,
} from "../../../../constants";
import {
  usePrivateAccess,
  useUserId,
  useUserKey,
} from "../../../../redux/selectors/userSelectors";
import { logout } from "../../../../redux/slices/user";
import { deleteAccount, downgrade } from "../../../api/user";
import { Button } from "../../../components/Generic/Button";

import { LoginAccountDeleteModal } from "./LoginAccountDeleteModal";
import { LoginBox } from "./LoginBox";

export function LoginAccountManagement(): JSX.Element {
  const userId = useUserId();
  const userKey = useUserKey();
  const privateAccess = usePrivateAccess();

  const dispatch = useDispatch();

  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const openDeleteModal = () => {
    setShowDeleteModal(true);
  };

  const closeDeleteModal = () => {
    setShowDeleteModal(false);
  };

  const handleLogout = useCallback(() => {
    dispatch(logout({ userKey: null }));
  }, [dispatch]);

  const handleAccountDelete = async () => {
    closeDeleteModal();
    setDeleting(true);
    setDeleteError("");
    try {
      if (!(await deleteAccount(userId as string, userKey as string))) {
        throw new Error();
      }
      handleLogout();
      window.location.href = GITHUB_APP_SETTINGS_URL;
    } catch {
      setDeleteError(
        "Account deletion could not be confirmed. Try deleting your account again.",
      );
    } finally {
      setDeleting(false);
    }
  };

  return (
    <LoginBox>
      {deleteError && <p role="alert">{deleteError}</p>}
      {privateAccess !== null && (
        <div className="mb-4">
          {privateAccess ? (
            <div className="flex flex-wrap items-center gap-4">
              <a
                className="max-w-full"
                href={
                  WORKERS
                    ? "/api/downgrade"
                    : `/api/downgrade?user_key=${encodeURIComponent(userKey ?? "")}`
                }
                onClick={(event) => {
                  if (WORKERS && userKey) {
                    event.preventDefault();
                    downgrade(userKey);
                  }
                }}
              >
                <Button
                  variant="soft"
                  className="h-12 flex justify-center items-center w-[320px] max-w-full"
                >
                  <GithubIcon className="w-6 h-6" />
                  <span className="ml-2 xl:text-lg">
                    Downgrade to Public Access
                  </span>
                </Button>
              </a>
              <p className="text-sm text-base-content/70 flex-1">
                Switch to public access if you prefer not to share private
                contributions.
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-4">
              <a className="max-w-full" href={GITHUB_PRIVATE_AUTH_URL}>
                <Button
                  variant="primary"
                  className="h-12 flex justify-center items-center w-[320px] max-w-full"
                >
                  <GithubIcon className="w-6 h-6" />
                  <span className="ml-2 xl:text-lg">
                    Upgrade to Private Access
                  </span>
                </Button>
              </a>
              <p className="text-sm text-base-content/70 flex-1">
                Upgrade to include contributions in private repositories for
                more complete and accurate stats.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Delete Account Button */}
      <div className="mt-6 flex flex-wrap items-center gap-4">
        <Button
          variant="soft"
          className="h-12 flex justify-center items-center w-[320px] max-w-full"
          disabled={deleting}
          onClick={openDeleteModal}
        >
          <span className="xl:text-lg text-error text-shadow-none">
            Delete Account
          </span>
        </Button>
        <p className="text-sm text-base-content/70 flex-1">
          This will delete your GitHub-Stats-Extended account and then redirect
          you to a GitHub screen where you can revoke your access token.
        </p>
      </div>

      {/* Logout Button */}
      <div className="mt-6 flex flex-wrap items-center gap-4">
        <Button
          variant="soft"
          className="h-12 flex justify-center items-center w-[320px] max-w-full"
          onClick={handleLogout}
        >
          <span className="xl:text-lg">Log Out</span>
        </Button>
        <p className="text-sm text-base-content/70 flex-1">
          Log out from GitHub-Stats-Extended.
        </p>
      </div>

      {showDeleteModal && (
        <LoginAccountDeleteModal
          onClose={closeDeleteModal}
          onConfirm={() => {
            void handleAccountDelete();
          }}
        />
      )}
    </LoginBox>
  );
}
