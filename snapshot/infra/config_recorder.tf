# -----------------------------------------------------------------------------
# Hybrid AWS Config Recording (us-east-1 with global types; us-east-2 regional)
# - Continuous recording: IAM, S3, KMS, VPC, Security Groups, RDS, CloudTrail, Secrets
# - Daily periodic recording: ENIs, EC2, Lambda, LogGroups
# - Aggregator: var.aggregator_name ("stakwork")
# -----------------------------------------------------------------------------

locals {
  daily_periodic_config_types = [
    "AWS::EC2::NetworkInterface",
    "AWS::EC2::Instance",
    "AWS::Lambda::Function",
    "AWS::Logs::LogGroup",
  ]
}

resource "aws_iam_role" "config_recorder" {
  name = "${var.lambda_name}-config-recorder"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "config.amazonaws.com" }
        Action    = "sts:AssumeRole"
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "config_recorder" {
  role       = aws_iam_role.config_recorder.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWS_ConfigRole"
}

resource "aws_config_configuration_recorder" "us_east_1" {
  provider = aws.us_east_1
  name     = "default"
  role_arn = aws_iam_role.config_recorder.arn

  recording_group {
    all_supported                 = true
    include_global_resource_types = true
  }

  recording_mode {
    recording_frequency = "CONTINUOUS"

    recording_mode_override {
      description         = "Daily periodic recording for high-churn resource types"
      recording_frequency = "DAILY"
      resource_types      = local.daily_periodic_config_types
    }
  }
}

resource "aws_config_configuration_recorder" "us_east_2" {
  provider = aws.us_east_2
  name     = "default"
  role_arn = aws_iam_role.config_recorder.arn

  recording_group {
    all_supported                 = true
    include_global_resource_types = false
  }

  recording_mode {
    recording_frequency = "CONTINUOUS"

    recording_mode_override {
      description         = "Daily periodic recording for high-churn resource types"
      recording_frequency = "DAILY"
      resource_types      = local.daily_periodic_config_types
    }
  }
}

resource "aws_iam_role" "config_aggregator" {
  name = "${var.aggregator_name}-config-aggregator"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect    = "Allow"
        Principal = { Service = "config.amazonaws.com" }
        Action    = "sts:AssumeRole"
      }
    ]
  })
}

resource "aws_iam_role_policy_attachment" "config_aggregator" {
  role       = aws_iam_role.config_aggregator.name
  policy_arn = "arn:aws:iam::aws:policy/service-role/AWSConfigRoleForOrganizations"
}

resource "aws_config_configuration_aggregator" "stakwork" {
  provider = aws.us_east_1
  name     = var.aggregator_name

  organization_aggregation_source {
    all_regions = false
    regions     = var.active_regions
    role_arn    = aws_iam_role.config_aggregator.arn
  }
}

# -----------------------------------------------------------------------------
# AWS Resource Explorer (aggregator index in us-east-1, local index in us-east-2)
# -----------------------------------------------------------------------------

resource "aws_resourceexplorer2_index" "us_east_1" {
  provider = aws.us_east_1
  type     = "AGGREGATOR"
}

resource "aws_resourceexplorer2_index" "us_east_2" {
  provider = aws.us_east_2
  type     = "LOCAL"
}

resource "aws_resourceexplorer2_view" "default" {
  provider     = aws.us_east_1
  name         = "${var.aggregator_name}-all-resources"
  default_view = true

  included_property {
    name = "tags"
  }

  depends_on = [aws_resourceexplorer2_index.us_east_1]
}
