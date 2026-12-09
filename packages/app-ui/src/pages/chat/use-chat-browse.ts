import { useEffect, useState } from "react";
import { useRouteState } from "@/router";
import { SAVED_FILTER_DEFAULT, type SavedFilterState } from "@/pages/chat/saved-list-view";
import { SEARCH_FILTER_DEFAULT, type SearchFilterState } from "@/pages/chat/search-panel";
import { senderFilterFromParam } from "@/features/search/sender-filter-select";

/** Session filters survive presentation changes; URL seeds remain one-way. */
export function useChatBrowse() {
  const route = useRouteState();

  const [savedFilter, setSavedFilter] = useState<SavedFilterState>(SAVED_FILTER_DEFAULT);

  const [searchFilter, setSearchFilter] = useState<SearchFilterState>(SEARCH_FILTER_DEFAULT);

  const seedReset = route.searchFilterReset;

  const seedWorkspace = route.searchWorkspace;

  const seedSender = route.searchSender;

  useEffect(() => {
    if (route.chatView !== "search") {
      return;
    }
    if (!seedReset) {
      return;
    }
    const sender = senderFilterFromParam(seedSender);
    setSearchFilter({
      ...SEARCH_FILTER_DEFAULT,
      ...(seedWorkspace ? { workspace: `workspace:${seedWorkspace}` as const } : {}),
      ...(sender ? { sender } : {}),
    });
  }, [route.chatView, seedReset, seedWorkspace, seedSender]);

  return {
    savedFilter,
    setSavedFilter,
    searchFilter,
    setSearchFilter,
  };
}
