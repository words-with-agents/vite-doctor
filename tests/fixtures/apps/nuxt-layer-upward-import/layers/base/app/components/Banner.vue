<script setup lang="ts">
import { brandName } from "../../../../app/utils/brand";
import { slugify } from "../utils/slugify";
</script>

<template>
  <h1 :id="slugify(brandName)">{{ brandName }}</h1>
</template>
